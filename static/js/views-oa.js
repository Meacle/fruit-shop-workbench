import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js?v=3.2.0";
import { icon } from "/static/js/icons.js?v=3.2.0";
import { canManageOa, closeModal, currentMonthIso, openModal, refreshGlobalMeta, state, toast, todayIso } from "/static/js/state.js?v=3.2.0";

const OA_TABS = [
  ["attendance", "1. 打卡与工时薪资"],
  ["shifts", "2. 极简周排班表"],
  ["sop", "3. SOP 与交接班"],
  ["approvals", "4. 报销与报损审批"],
  ["announcements", "5. 门店公告与回执"],
  ["restock", "6. 缺货与耗材提报"],
];

let oaMonth = currentMonthIso();
let oaWeekStart = todayIso();
let oaSopDate = todayIso();

function mondayStr(iso) {
  const d = new Date(`${iso}T00:00:00`);
  const day = d.getDay() || 7;
  d.setDate(d.getDate() - (day - 1));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function addDaysStr(iso, days) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

async function compressImageFile(file) {
  if (!file || !file.type || !file.type.startsWith("image/")) return file;
  try {
    const imgUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = imgUrl;
    });
    const maxDim = 1280;
    let w = img.width;
    let h = img.height;
    if (w > maxDim || h > maxDim) {
      const ratio = Math.min(maxDim / w, maxDim / h);
      w = Math.round(w * ratio);
      h = Math.round(h * ratio);
    }
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(imgUrl);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.78));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], (file.name || "receipt").replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch (_) {
    return file;
  }
}

export function openRestockModal(onSaved) {
  openModal(
    "提报缺货 / 消耗品补货",
    `
    <form id="oa-restock-modal-form" class="flex flex-col gap-3.5">
      <div class="field-group">
        <label class="field-label" for="rm-name">缺货品名</label>
        <input id="rm-name" type="text" required class="field-input" placeholder="例如：450ml 果切盒 / 冰袋 / 草莓" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label" for="rm-cat">分类</label>
          <select id="rm-cat" class="field-select">
            <option value="水果">水果</option>
            <option value="零食">零食</option>
            <option value="果切盒">果切盒</option>
            <option value="冰袋">冰袋</option>
            <option value="手提袋">手提袋</option>
            <option value="其他耗材">其他耗材</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="rm-urg">紧迫程度</label>
          <select id="rm-urg" class="field-select">
            <option value="normal">常规补货</option>
            <option value="urgent">紧急（次日必采）</option>
          </select>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label" for="rm-note">备注说明（选填）</label>
        <input id="rm-note" type="text" class="field-input" placeholder="例如：仅剩约 20 个盒盖，明日早班前需要" />
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-outline" id="rm-cancel">取消</button>
        <button type="submit" class="btn btn-primary">提交采购待办</button>
      </div>
    </form>
    `,
    "460px"
  );
  document.getElementById("rm-cancel")?.addEventListener("click", closeModal);
  document.getElementById("oa-restock-modal-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/oa/restock", {
        method: "POST",
        body: {
          item_name: document.getElementById("rm-name").value.trim(),
          category: document.getElementById("rm-cat").value,
          urgency: document.getElementById("rm-urg").value,
          note: document.getElementById("rm-note").value.trim(),
        },
      });
      closeModal();
      toast("已提报缺货/耗材，已汇总至次日采购待办清单", "ok");
      await refreshGlobalMeta();
      await onSaved?.();
    } catch (err) {
      toast(err.message || "提交失败", "error");
    }
  });
}

export async function renderOaView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const activeTab = OA_TABS.some(([k]) => k === state.oaTab) ? state.oaTab : "attendance";
  state.oaTab = activeTab;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">门店协同 OA</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            ${canManageOa() ? "管理态：可管理排班、SOP、发布公告、审批报销报损与核销采购待办" : "员工态：上班打卡、查看排班、完成 SOP、交接留言、提报缺货与报销"}
          </p>
        </div>
        <button type="button" id="oa-quick-restock-btn" class="btn btn-primary">
          ${icon("plus", 15)}
          <span>提报缺货 / 耗材</span>
        </button>
      </div>

      <div class="seg-bar flex-wrap" role="tablist">
        ${OA_TABS.map(
          ([key, label]) =>
            `<button type="button" class="seg-tab ${activeTab === key ? "active" : ""}" data-oa-tab="${key}">${label}</button>`
        ).join("")}
      </div>

      <div id="oa-tab-slot"></div>
    </section>
  `;

  root.querySelector("#oa-quick-restock-btn")?.addEventListener("click", () => {
    openRestockModal(() => renderOaView());
  });
  root.querySelectorAll("[data-oa-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.oaTab = btn.dataset.oaTab;
      renderOaView();
    });
  });

  const slot = document.getElementById("oa-tab-slot");
  if (activeTab === "shifts") await renderShiftsTab(slot);
  else if (activeTab === "sop") await renderSopHandoverTab(slot);
  else if (activeTab === "approvals") await renderApprovalsTab(slot);
  else if (activeTab === "announcements") await renderAnnouncementsTab(slot);
  else if (activeTab === "restock") await renderRestockTab(slot);
  else await renderAttendanceTab(slot);
}

/* -------------------- Tab 1: Attendance & Payroll -------------------- */
async function renderAttendanceTab(slot) {
  const data = await apiRequest(`/api/oa/attendance?month=${encodeURIComponent(oaMonth)}`);
  const isMgr = Boolean(data.can_manage);
  const working = data.active_shift;

  const myRows = (data.my_records || []).length
    ? data.my_records
        .map(
          (r) => `
          <tr>
            <td class="num font-semibold">${escapeHtml(r.work_date)}</td>
            <td class="num text-xs">${escapeHtml(r.clock_in_at)}</td>
            <td class="num text-xs">${escapeHtml(r.clock_out_at || "进行中")}</td>
            <td class="text-right num font-bold">${fmtNum(r.hours, 2)} h</td>
            <td><span class="badge ${r.status === "WORKING" ? "badge-amber" : r.status === "ADJUSTED" ? "badge-brand" : "badge-emerald"}">${r.status === "WORKING" ? "在岗" : r.status === "ADJUSTED" ? "已修正" : "已完成"}</span></td>
            <td class="num text-xs" style="color: var(--ink-muted);">${escapeHtml(r.clock_in_ip || "-")}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="text-center py-6 text-xs" style="color: var(--ink-muted);">本月暂无个人打卡记录</td></tr>`;

  const payrollHtml = isMgr
    ? `
      <div class="panel overflow-hidden">
        <div class="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border-subtle);">
          <div>
            <h3 class="text-sm font-bold m-0">月度工时与应发薪资汇总（${escapeHtml(data.month)}）</h3>
            <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">时薪在「账号与权限管理」中配置；总计应发 <strong class="num">${fmtMoney(data.total_part_time_pay)}</strong></p>
          </div>
          <button type="button" id="oa-sync-pnl-btn" class="btn btn-primary btn-sm">一键同步至月度损益表（兼职人工）</button>
        </div>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>员工</th>
                <th>岗位</th>
                <th class="text-right">打卡班次</th>
                <th class="text-right">总工时</th>
                <th class="text-right">时薪</th>
                <th class="text-right">应发工资</th>
              </tr>
            </thead>
            <tbody>
              ${(data.payroll_summary || [])
                .map(
                  (p) => `
                  <tr>
                    <td><div class="font-bold">${escapeHtml(p.display_name)}</div><div class="text-xs num" style="color: var(--ink-muted);">${escapeHtml(p.username)}</div></td>
                    <td><span class="badge badge-neutral">${escapeHtml(p.role_label || "普通账号")}</span></td>
                    <td class="text-right num">${p.shift_count}</td>
                    <td class="text-right num font-semibold">${fmtNum(p.total_hours, 2)} h</td>
                    <td class="text-right num">${fmtMoney(p.hourly_rate)}/h</td>
                    <td class="text-right num font-bold" style="color: var(--emerald-ink);">${fmtMoney(p.payable_amount)}</td>
                  </tr>`
                )
                .join("") || `<tr><td colspan="6" class="text-center py-6 text-xs" style="color: var(--ink-muted);">暂无人员工时数据</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel overflow-hidden">
        <div class="px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
          <h3 class="text-sm font-bold m-0">全员打卡明细（异常可手动修正）</h3>
          <span class="badge badge-neutral num">${(data.all_records || []).length} 条</span>
        </div>
        <div class="data-table-wrap" style="max-height: 360px; overflow-y: auto;">
          <table class="data-table">
            <thead>
              <tr>
                <th>员工</th>
                <th>日期</th>
                <th>上班时间</th>
                <th>下班时间</th>
                <th class="text-right">工时</th>
                <th>状态</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              ${(data.all_records || [])
                .map(
                  (r) => `
                  <tr>
                    <td class="font-semibold">${escapeHtml(r.display_name)}</td>
                    <td class="num text-xs">${escapeHtml(r.work_date)}</td>
                    <td class="num text-xs">${escapeHtml(r.clock_in_at)}</td>
                    <td class="num text-xs">${escapeHtml(r.clock_out_at || "未下班")}</td>
                    <td class="text-right num font-bold">${fmtNum(r.hours, 2)} h</td>
                    <td><span class="badge ${r.status === "WORKING" ? "badge-amber" : r.status === "ADJUSTED" ? "badge-brand" : "badge-emerald"}">${r.status === "WORKING" ? "在岗" : r.status === "ADJUSTED" ? "已修正" : "完成"}</span></td>
                    <td class="text-right"><button type="button" class="btn btn-sm btn-outline" data-att-adj="${r.id}">修正</button></td>
                  </tr>`
                )
                .join("") || `<tr><td colspan="7" class="text-center py-6 text-xs" style="color: var(--ink-muted);">本月暂无打卡记录</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `
    : "";

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <div class="panel p-6 flex flex-wrap items-center justify-between gap-4">
        <div class="flex flex-col gap-1.5">
          <div class="text-xs font-semibold" style="color: var(--ink-muted);">当前考勤状态</div>
          <div class="text-xl font-bold">
            ${working ? `已上班打卡（${escapeHtml(working.clock_in_at)}）` : "当前未在岗，点击右侧按钮开始上班打卡"}
          </div>
          <div class="text-xs num" style="color: var(--ink-secondary);">
            本月本人累计工时：<strong>${fmtNum(data.my_total_hours, 2)} 小时</strong>
            ${data.my_hourly_rate > 0 ? ` · 时薪 ${fmtMoney(data.my_hourly_rate)}/h · 预计薪资 <strong style="color: var(--emerald-ink);">${fmtMoney(data.my_estimated_pay)}</strong>` : ""}
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-3">
          <input id="oa-att-month" type="month" class="field-input num font-semibold" value="${escapeHtml(oaMonth)}" />
          ${
            working
              ? `<button type="button" id="oa-clock-out-btn" class="btn btn-danger clock-hero-btn">${icon("clock", 18)}<span>下班打卡</span></button>`
              : `<button type="button" id="oa-clock-in-btn" class="btn btn-emerald clock-hero-btn">${icon("clock", 18)}<span>上班打卡</span></button>`
          }
        </div>
      </div>

      <div class="panel overflow-hidden">
        <div class="px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
          <h3 class="text-sm font-bold m-0">我的本月考勤记录</h3>
          <span class="badge badge-neutral num">${(data.my_records || []).length} 条</span>
        </div>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>上班时间</th>
                <th>下班时间</th>
                <th class="text-right">工时</th>
                <th>状态</th>
                <th>打卡设备 IP</th>
              </tr>
            </thead>
            <tbody>${myRows}</tbody>
          </table>
        </div>
      </div>

      ${payrollHtml}
    </div>
  `;

  slot.querySelector("#oa-att-month")?.addEventListener("change", (e) => {
    oaMonth = e.target.value || currentMonthIso();
    renderAttendanceTab(slot);
  });

  slot.querySelector("#oa-clock-in-btn")?.addEventListener("click", async () => {
    try {
      await apiRequest("/api/oa/attendance/clock-in", { method: "POST", body: {} });
      toast("上班打卡成功", "ok");
      await renderAttendanceTab(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  });

  slot.querySelector("#oa-clock-out-btn")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/oa/attendance/clock-out", { method: "POST", body: {} });
      toast(`下班打卡成功，本次工时 ${fmtNum(res.record?.hours || 0, 2)} 小时`, "ok");
      await renderAttendanceTab(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  });

  slot.querySelector("#oa-sync-pnl-btn")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/oa/attendance/sync-pnl", { method: "POST", body: { month: oaMonth } });
      toast(res.message, "ok");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  slot.querySelectorAll("[data-att-adj]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rec = (data.all_records || []).find((x) => Number(x.id) === Number(btn.dataset.attAdj));
      if (!rec) return;
      openModal(
        `修正打卡：${rec.display_name} (${rec.work_date})`,
        `
        <form id="att-adj-form" class="flex flex-col gap-3">
          <div class="field-group"><label class="field-label">上班时间 (YYYY-MM-DD HH:MM:SS)</label><input id="adj-in" class="field-input num" value="${escapeHtml(rec.clock_in_at)}" required /></div>
          <div class="field-group"><label class="field-label">下班时间 (YYYY-MM-DD HH:MM:SS，可空)</label><input id="adj-out" class="field-input num" value="${escapeHtml(rec.clock_out_at || "")}" /></div>
          <div class="field-group"><label class="field-label">核定工时 (小时，留空自动按时间差计算)</label><input id="adj-hrs" type="number" step="0.01" min="0" class="field-input num" value="${escapeHtml(rec.hours)}" /></div>
          <div class="field-group"><label class="field-label">修正说明</label><input id="adj-note" class="field-input" value="${escapeHtml(rec.note || "")}" placeholder="如：补卡/忘打下班卡" /></div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" class="btn btn-outline" id="adj-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存修正</button>
          </div>
        </form>`,
        "460px"
      );
      document.getElementById("adj-cancel")?.addEventListener("click", closeModal);
      document.getElementById("att-adj-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const hrsVal = document.getElementById("adj-hrs").value.trim();
          await apiRequest(`/api/oa/attendance/${rec.id}`, {
            method: "PUT",
            body: {
              clock_in_at: document.getElementById("adj-in").value.trim(),
              clock_out_at: document.getElementById("adj-out").value.trim(),
              hours: hrsVal === "" ? null : Number(hrsVal),
              note: document.getElementById("adj-note").value.trim(),
            },
          });
          closeModal();
          toast("考勤记录已修正", "ok");
          await renderAttendanceTab(slot);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  });
}

/* -------------------- Tab 2: Weekly Shift Schedule -------------------- */
async function renderShiftsTab(slot) {
  oaWeekStart = mondayStr(oaWeekStart);
  const data = await apiRequest(`/api/oa/shifts?week_start=${encodeURIComponent(oaWeekStart)}`);
  const isMgr = canManageOa();
  const myId = Number(state.user?.id);

  const headCols = data.days.map((d) => `<th>${escapeHtml(d.label)}<br/><span class="num font-normal" style="color: var(--ink-muted);">${escapeHtml(d.short)}</span></th>`).join("");
  const bodyRows = data.slots
    .map((sl) => {
      const cells = data.days
        .map((d) => {
          const list = data.assignments[`${d.date}:${sl.key}`] || [];
          const hasMine = list.some((x) => Number(x.user_id) === myId);
          const badges = list.length
            ? list
                .map(
                  (x) =>
                    `<div class="badge ${Number(x.user_id) === myId ? "badge-brand" : "badge-neutral"} mb-1 mr-1">${escapeHtml(x.display_name)}</div>`
                )
                .join("")
            : `<span class="text-[11px]" style="color: var(--ink-muted);">${isMgr ? "点击安排" : "未排"}</span>`;
          return `<td class="shift-cell ${hasMine ? "is-mine" : ""}" data-shift-date="${d.date}" data-shift-slot="${sl.key}">${badges}</td>`;
        })
        .join("");
      return `<tr><th style="width: 90px;">${escapeHtml(sl.label)}</th>${cells}</tr>`;
    })
    .join("");

  slot.innerHTML = `
    <div class="panel overflow-hidden">
      <div class="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border-subtle);">
        <div>
          <h3 class="text-sm font-bold m-0">周排班表（${escapeHtml(data.week_start)} 至 ${escapeHtml(data.week_end)}）</h3>
          <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">橘色高亮格为您本人的班次${isMgr ? "；点击任意单元格可安排人员" : ""}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" id="sh-prev" class="btn btn-sm btn-outline">上一周</button>
          <button type="button" id="sh-this" class="btn btn-sm btn-outline">本周</button>
          <button type="button" id="sh-next" class="btn btn-sm btn-outline">下一周</button>
          ${isMgr ? `<button type="button" id="sh-copy-prev" class="btn btn-sm btn-primary">复制上周排班</button>` : ""}
        </div>
      </div>
      <div class="data-table-wrap p-3">
        <table class="shift-grid-table">
          <thead><tr><th>班次</th>${headCols}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
    </div>
  `;

  slot.querySelector("#sh-prev")?.addEventListener("click", () => {
    oaWeekStart = addDaysStr(oaWeekStart, -7);
    renderShiftsTab(slot);
  });
  slot.querySelector("#sh-this")?.addEventListener("click", () => {
    oaWeekStart = mondayStr(todayIso());
    renderShiftsTab(slot);
  });
  slot.querySelector("#sh-next")?.addEventListener("click", () => {
    oaWeekStart = addDaysStr(oaWeekStart, 7);
    renderShiftsTab(slot);
  });
  slot.querySelector("#sh-copy-prev")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/oa/shifts/copy-prev-week", { method: "POST", body: { week_start: oaWeekStart } });
      toast(`已从上周复制 ${res.copied_count || 0} 条排班`, "ok");
      await renderShiftsTab(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  });

  if (isMgr) {
    slot.querySelectorAll("[data-shift-date]").forEach((cell) => {
      cell.addEventListener("click", () => {
        const sd = cell.dataset.shiftDate;
        const ss = cell.dataset.shiftSlot;
        const curList = data.assignments[`${sd}:${ss}`] || [];
        const curSet = new Set(curList.map((x) => Number(x.user_id)));
        const slotLabel = (data.slots.find((x) => x.key === ss) || {}).label || ss;
        const checks = data.users
          .map(
            (u) => `
            <label class="perm-check p-2 rounded-lg" style="background: var(--bg-subtle);">
              <input type="checkbox" class="sh-user-cb" value="${u.id}" ${curSet.has(Number(u.id)) ? "checked" : ""} />
              <span><strong>${escapeHtml(u.display_name)}</strong> <span style="color: var(--ink-muted);">(${escapeHtml(u.role_label || u.username)})</span></span>
            </label>`
          )
          .join("");
        openModal(
          `安排排班：${sd} ${slotLabel}`,
          `<form id="sh-edit-form" class="flex flex-col gap-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">${checks}</div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" class="btn btn-outline" id="sh-cancel">取消</button>
              <button type="submit" class="btn btn-primary">保存本班次</button>
            </div>
          </form>`,
          "460px"
        );
        document.getElementById("sh-cancel")?.addEventListener("click", closeModal);
        document.getElementById("sh-edit-form")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const ids = Array.from(document.querySelectorAll(".sh-user-cb:checked")).map((cb) => Number(cb.value));
          try {
            await apiRequest("/api/oa/shifts", {
              method: "PUT",
              body: { shift_date: sd, shift_slot: ss, user_ids: ids },
            });
            closeModal();
            toast("排班已更新", "ok");
            await renderShiftsTab(slot);
          } catch (err) {
            toast(err.message, "error");
          }
        });
      });
    });
  }
}

/* -------------------- Tab 3: SOP Checklist & Shift Handover -------------------- */
async function renderSopHandoverTab(slot) {
  const isMgr = canManageOa();
  const [sop, hoRes] = await Promise.all([
    apiRequest(`/api/oa/sop?sop_date=${encodeURIComponent(oaSopDate)}`),
    apiRequest("/api/oa/handovers"),
  ]);
  const handovers = hoRes.items || [];

  const renderGroup = (type, label) => {
    const list = sop.items.filter((x) => x.shift_type === type);
    return `
      <div class="flex flex-col gap-2">
        <div class="text-xs font-bold" style="color: var(--ink-secondary);">${label}</div>
        ${list
          .map(
            (it) => `
            <div class="sop-row ${it.completed ? "done" : ""}">
              <label class="flex items-center gap-2.5 flex-1 cursor-pointer min-w-0">
                <input type="checkbox" class="oa-sop-cb" data-tid="${it.id}" ${it.completed ? "checked" : ""} />
                <div class="min-w-0">
                  <div class="text-xs font-semibold ${it.completed ? "line-through" : ""}">${escapeHtml(it.title)}</div>
                  ${it.completed ? `<div class="text-[11px] num" style="color: var(--emerald-ink);">已完成：${escapeHtml(it.completed_by_name)} (${escapeHtml(it.completed_at.slice(11, 16))})</div>` : ""}
                </div>
              </label>
              ${isMgr ? `<button type="button" class="btn btn-sm btn-danger" data-sop-del="${it.id}">删除</button>` : ""}
            </div>`
          )
          .join("") || `<div class="text-xs" style="color: var(--ink-muted);">暂无检查项</div>`}
      </div>
    `;
  };

  slot.innerHTML = `
    <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      <div class="panel p-5 xl:col-span-6 flex flex-col gap-4">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b" style="border-color: var(--border-subtle);">
          <div>
            <h3 class="text-base font-bold m-0">开闭店 SOP 清单</h3>
            <p class="text-xs m-0 mt-0.5 num" style="color: var(--ink-muted);">开店 ${sop.summary.open_done}/${sop.summary.open_total} · 闭店 ${sop.summary.close_done}/${sop.summary.close_total}</p>
          </div>
          <input id="oa-sop-date" type="date" class="field-input num text-xs" style="width: 145px;" value="${escapeHtml(oaSopDate)}" />
        </div>
        ${renderGroup("open", "早班开店检查")}
        ${renderGroup("close", "晚班闭店检查")}
        ${
          isMgr
            ? `<form id="oa-sop-add-form" class="pt-3 border-t flex flex-wrap gap-2" style="border-color: var(--border-subtle);">
                <select id="oa-sop-type" class="field-select text-xs" style="width: 110px;">
                  <option value="open">早班开店</option>
                  <option value="close">晚班闭店</option>
                </select>
                <input id="oa-sop-title" type="text" required class="field-input text-xs flex-1" placeholder="新增检查项内容..." />
                <button type="submit" class="btn btn-sm btn-primary">添加</button>
              </form>`
            : ""
        }
      </div>

      <div class="panel p-5 xl:col-span-6 flex flex-col gap-4">
        <h3 class="text-base font-bold m-0 pb-2 border-b" style="border-color: var(--border-subtle);">交接班留言板</h3>
        <form id="oa-ho-form" class="flex flex-col gap-2.5 p-3.5 rounded-xl" style="background: var(--bg-subtle);">
          <div class="flex gap-2">
            <input id="ho-title" type="text" required class="field-input text-xs flex-1" placeholder="例如：王女士明日下午取车厘子礼盒" />
            <select id="ho-prio" class="field-select text-xs" style="width: 96px;">
              <option value="normal">普通</option>
              <option value="urgent">紧急</option>
            </select>
          </div>
          <textarea id="ho-content" rows="2" class="field-input text-xs" placeholder="补充说明（选填）"></textarea>
          <div class="flex justify-end"><button type="submit" class="btn btn-sm btn-primary">发布交接留言</button></div>
        </form>
        <div class="flex flex-col gap-2.5" style="max-height: 460px; overflow-y: auto;">
          ${handovers
            .map(
              (h) => `
              <div class="${h.status === "OPEN" && h.priority === "urgent" ? "panel-redline" : h.status === "OPEN" ? "panel-amber" : "panel"} p-3.5 flex flex-col gap-1.5">
                <div class="flex items-start justify-between gap-2">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="badge ${h.status === "DONE" ? "badge-emerald" : h.priority === "urgent" ? "badge-crimson" : "badge-amber"}">${h.status === "DONE" ? "已接手" : h.priority === "urgent" ? "紧急待接" : "待接手"}</span>
                    <strong class="text-xs">${escapeHtml(h.title)}</strong>
                  </div>
                  ${h.status === "OPEN" ? `<button type="button" class="btn btn-sm btn-outline shrink-0" data-ho-done="${h.id}">已接手处理</button>` : ""}
                </div>
                ${h.content ? `<div class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(h.content)}</div>` : ""}
                <div class="text-[11px] num" style="color: var(--ink-muted);">
                  发布：${escapeHtml(h.created_by_name)} (${escapeHtml(h.created_at)})
                  ${h.status === "DONE" ? ` · 接手：${escapeHtml(h.handled_by_name)} (${escapeHtml(h.handled_at)})` : ""}
                </div>
              </div>`
            )
            .join("") || `<div class="text-center py-6 text-xs" style="color: var(--ink-muted);">暂无交接班留言</div>`}
        </div>
      </div>
    </div>
  `;

  slot.querySelector("#oa-sop-date")?.addEventListener("change", (e) => {
    oaSopDate = e.target.value || todayIso();
    renderSopHandoverTab(slot);
  });
  slot.querySelectorAll(".oa-sop-cb").forEach((cb) => {
    cb.addEventListener("change", async () => {
      try {
        await apiRequest("/api/oa/sop/toggle", {
          method: "POST",
          body: { template_id: Number(cb.dataset.tid), sop_date: oaSopDate, completed: cb.checked },
        });
        await renderSopHandoverTab(slot);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  slot.querySelector("#oa-sop-add-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/oa/sop/templates", {
        method: "POST",
        body: { shift_type: document.getElementById("oa-sop-type").value, title: document.getElementById("oa-sop-title").value.trim() },
      });
      toast("已新增 SOP 检查项", "ok");
      await renderSopHandoverTab(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  });
  slot.querySelectorAll("[data-sop-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiRequest(`/api/oa/sop/templates/${btn.dataset.sopDel}`, { method: "DELETE" });
      await renderSopHandoverTab(slot);
    });
  });
  slot.querySelector("#oa-ho-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/oa/handovers", {
        method: "POST",
        body: {
          title: document.getElementById("ho-title").value.trim(),
          priority: document.getElementById("ho-prio").value,
          content: document.getElementById("ho-content").value.trim(),
        },
      });
      toast("交接班留言已发布", "ok");
      await refreshGlobalMeta();
      await renderSopHandoverTab(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  });
  slot.querySelectorAll("[data-ho-done]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/oa/handovers/${btn.dataset.hoDone}/handle`, { method: "POST" });
        toast("已标记接手处理", "ok");
        await refreshGlobalMeta();
        await renderSopHandoverTab(slot);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

/* -------------------- Tab 4: Petty Cash & Large Shrinkage Approvals -------------------- */
async function renderApprovalsTab(slot) {
  const isMgr = canManageOa();
  const data = await apiRequest("/api/oa/approvals");
  const items = data.items || [];

  slot.innerHTML = `
    <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      <form id="oa-apr-form" class="panel p-5 xl:col-span-4 flex flex-col gap-3">
        <h3 class="text-base font-bold m-0 pb-2 border-b" style="border-color: var(--border-subtle);">提交报销 / 大额报损申请</h3>
        <div class="field-group">
          <label class="field-label" for="apr-type">申请类型</label>
          <select id="apr-type" class="field-select">
            <option value="petty_cash">零星垫付报销（同意后计入月度杂费）</option>
            <option value="large_shrinkage">大额报损申请（同意后写入报损记录）</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="apr-title">事项标题</label>
          <input id="apr-title" type="text" required class="field-input" placeholder="如：购买透明胶带 5 卷 / 整箱草莓受压报损" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div class="field-group">
            <label class="field-label" for="apr-amount">金额 (元)</label>
            <input id="apr-amount" type="number" step="0.01" min="0.01" required class="field-input num font-bold" placeholder="0.00" />
          </div>
          <div class="field-group">
            <label class="field-label" for="apr-month">归属月份</label>
            <input id="apr-month" type="month" class="field-input num" value="${currentMonthIso()}" />
          </div>
        </div>
        <div id="apr-loss-qty-wrap" class="field-group hidden">
          <label class="field-label" for="apr-loss-qty">报损数量（选填）</label>
          <input id="apr-loss-qty" type="number" step="0.1" min="0" class="field-input num" placeholder="例如：3.5" />
        </div>
        <div class="field-group">
          <label class="field-label" for="apr-desc">详情说明</label>
          <textarea id="apr-desc" rows="2" class="field-input text-xs" placeholder="简述采购用途或报损原因"></textarea>
        </div>
        <div class="field-group">
          <label class="field-label" for="apr-photo">凭证照片（选填，自动压缩）</label>
          <input id="apr-photo" type="file" accept="image/*" class="field-input text-xs" />
        </div>
        <button type="submit" class="btn btn-primary w-full justify-center">提交单级审批</button>
      </form>

      <div class="panel xl:col-span-8 overflow-hidden">
        <div class="px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
          <h3 class="text-sm font-bold m-0">${isMgr ? "审批台（全员申请）" : "我的审批记录"}</h3>
          <span class="badge badge-neutral num">${items.length} 条</span>
        </div>
        <div class="flex flex-col divide-y" style="border-color: var(--border-subtle);">
          ${items
            .map(
              (it) => `
              <div class="p-4 flex flex-wrap items-start justify-between gap-3">
                <div class="flex flex-col gap-1 min-w-0 flex-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="badge ${it.status === "APPROVED" ? "badge-emerald" : it.status === "REJECTED" ? "badge-crimson" : "badge-amber"}">${it.status === "APPROVED" ? "已同意并入账" : it.status === "REJECTED" ? "已驳回" : "待审批"}</span>
                    <span class="badge badge-neutral">${it.approval_type === "petty_cash" ? "垫付报销" : "大额报损"}</span>
                    <strong class="text-sm">${escapeHtml(it.title)}</strong>
                    <span class="num font-bold" style="color: var(--brand-orange-hover);">${fmtMoney(it.amount)}</span>
                  </div>
                  <div class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(it.description || "无补充说明")}</div>
                  <div class="text-[11px] num" style="color: var(--ink-muted);">
                    申请人：${escapeHtml(it.applicant_name)} · ${escapeHtml(it.created_at)}
                    ${it.posted_ref ? ` · 入账凭证：${escapeHtml(it.posted_ref)}` : ""}
                    ${it.review_note ? ` · 审核意见：${escapeHtml(it.review_note)}` : ""}
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  ${it.photo_path ? `<button type="button" class="btn btn-sm btn-outline" data-apr-photo="${escapeHtml(it.photo_path)}">看凭证</button>` : ""}
                  ${
                    isMgr && it.status === "PENDING"
                      ? `<button type="button" class="btn btn-sm btn-emerald" data-apr-ok="${it.id}">同意并自动入账</button>
                         <button type="button" class="btn btn-sm btn-danger" data-apr-rej="${it.id}">驳回</button>`
                      : ""
                  }
                </div>
              </div>`
            )
            .join("") || `<div class="p-8 text-center text-xs" style="color: var(--ink-muted);">暂无审批单</div>`}
        </div>
      </div>
    </div>
  `;

  slot.querySelector("#apr-type")?.addEventListener("change", (e) => {
    slot.querySelector("#apr-loss-qty-wrap")?.classList.toggle("hidden", e.target.value !== "large_shrinkage");
  });
  slot.querySelector("#oa-apr-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const fd = new FormData();
      fd.append("approval_type", document.getElementById("apr-type").value);
      fd.append("title", document.getElementById("apr-title").value.trim());
      fd.append("amount", document.getElementById("apr-amount").value);
      fd.append("expense_month", document.getElementById("apr-month").value);
      fd.append("loss_qty", document.getElementById("apr-loss-qty").value || "0");
      fd.append("description", document.getElementById("apr-desc").value.trim());
      const fInput = document.getElementById("apr-photo");
      if (fInput?.files?.[0]) {
        const compressed = await compressImageFile(fInput.files[0]);
        fd.append("photo", compressed);
      }
      await apiRequest("/api/oa/approvals", { method: "POST", body: fd });
      toast("审批单已提交", "ok");
      await refreshGlobalMeta();
      await renderApprovalsTab(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  });
  slot.querySelectorAll("[data-apr-photo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openModal("凭证照片预览", `<img src="${escapeHtml(btn.dataset.aprPhoto)}" alt="凭证" style="max-width:100%; border-radius:10px;" />`, "680px");
    });
  });
  slot.querySelectorAll("[data-apr-ok]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/oa/approvals/${btn.dataset.aprOk}/review`, { method: "POST", body: { decision: "APPROVED", review_note: "同意入账" } });
        toast("已同意并自动入账", "ok");
        await refreshGlobalMeta();
        await renderApprovalsTab(slot);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  slot.querySelectorAll("[data-apr-rej]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.aprRej;
      openModal(
        "驳回审批单",
        `<form id="apr-rej-form" class="flex flex-col gap-3">
          <div class="field-group"><label class="field-label">驳回原因（必填）</label><input id="apr-rej-note" required class="field-input" placeholder="如：凭证不清，请补拍小票" /></div>
          <div class="flex justify-end gap-2"><button type="button" class="btn btn-outline" id="apr-rej-cancel">取消</button><button type="submit" class="btn btn-danger">确认驳回</button></div>
        </form>`,
        "420px"
      );
      document.getElementById("apr-rej-cancel")?.addEventListener("click", closeModal);
      document.getElementById("apr-rej-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await apiRequest(`/api/oa/approvals/${id}/review`, {
            method: "POST",
            body: { decision: "REJECTED", review_note: document.getElementById("apr-rej-note").value.trim() },
          });
          closeModal();
          toast("已驳回该审批单", "ok");
          await refreshGlobalMeta();
          await renderApprovalsTab(slot);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  });
}

/* -------------------- Tab 5: Announcements & Read Receipts -------------------- */
async function renderAnnouncementsTab(slot) {
  const isMgr = canManageOa();
  const data = await apiRequest("/api/oa/announcements");
  const items = data.items || [];

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      ${
        isMgr
          ? `<form id="oa-ann-form" class="panel p-5 flex flex-col gap-3">
              <h3 class="text-base font-bold m-0">发布门店公告</h3>
              <input id="ann-title" type="text" required class="field-input font-semibold" placeholder="例如：今日草莓下调至 29.8 元/斤" />
              <textarea id="ann-content" rows="3" required class="field-input text-xs" placeholder="输入通知正文（调价、促销、打包规范等）"></textarea>
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex gap-4 text-xs">
                  <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="ann-req" type="checkbox" checked /><span>要求全员确认已读</span></label>
                  <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="ann-pin" type="checkbox" /><span>置顶显示</span></label>
                </div>
                <button type="submit" class="btn btn-primary">发布公告</button>
              </div>
            </form>`
          : ""
      }
      <div class="flex flex-col gap-3">
        ${items
          .map(
            (a) => `
            <div class="${!a.is_read && a.require_confirm ? "panel-amber" : "panel"} p-5 flex flex-col gap-2.5">
              <div class="flex flex-wrap items-start justify-between gap-2">
                <div class="flex items-center gap-2 flex-wrap">
                  ${a.is_pinned ? `<span class="badge badge-brand">置顶</span>` : ""}
                  ${a.is_read ? `<span class="badge badge-emerald">我已读</span>` : a.require_confirm ? `<span class="badge badge-crimson">待确认</span>` : ""}
                  <strong class="text-base">${escapeHtml(a.title)}</strong>
                </div>
                <div class="flex gap-2">
                  ${!a.is_read ? `<button type="button" class="btn btn-sm btn-primary" data-ann-ack="${a.id}">我已阅读并知晓</button>` : ""}
                  ${isMgr ? `<button type="button" class="btn btn-sm btn-danger" data-ann-del="${a.id}">删除</button>` : ""}
                </div>
              </div>
              <div class="text-sm whitespace-pre-wrap leading-relaxed" style="color: var(--ink-primary);">${escapeHtml(a.content)}</div>
              <div class="text-xs num" style="color: var(--ink-muted);">
                发布：${escapeHtml(a.created_by_name)} · ${escapeHtml(a.created_at)}
                ${a.is_read && a.my_read_at ? ` · 本人确认：${escapeHtml(a.my_read_at)}` : ""}
              </div>
              ${
                isMgr
                  ? `<div class="pt-2 border-t text-xs flex flex-wrap gap-3" style="border-color: var(--border-subtle);">
                      <span class="badge badge-emerald num">已读 ${a.read_count} / ${a.total_users}</span>
                      <span style="color: var(--ink-secondary);">未读名单：${(a.unread_users || []).length ? a.unread_users.map((u) => escapeHtml(u.display_name)).join("、") : "已全员确认"}</span>
                    </div>`
                  : ""
              }
            </div>`
          )
          .join("") || `<div class="panel p-8 text-center text-xs" style="color: var(--ink-muted);">暂无门店公告</div>`}
      </div>
    </div>
  `;

  slot.querySelector("#oa-ann-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/oa/announcements", {
        method: "POST",
        body: {
          title: document.getElementById("ann-title").value.trim(),
          content: document.getElementById("ann-content").value.trim(),
          require_confirm: Boolean(document.getElementById("ann-req")?.checked),
          is_pinned: Boolean(document.getElementById("ann-pin")?.checked),
        },
      });
      toast("公告已发布", "ok");
      await refreshGlobalMeta();
      await renderAnnouncementsTab(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  });
  slot.querySelectorAll("[data-ann-ack]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/oa/announcements/${btn.dataset.annAck}/ack`, { method: "POST" });
        toast("已确认阅读回执", "ok");
        await refreshGlobalMeta();
        await renderAnnouncementsTab(slot);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
  slot.querySelectorAll("[data-ann-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiRequest(`/api/oa/announcements/${btn.dataset.annDel}`, { method: "DELETE" });
      await refreshGlobalMeta();
      await renderAnnouncementsTab(slot);
    });
  });
}

/* -------------------- Tab 6: Restock & Consumables -------------------- */
async function renderRestockTab(slot) {
  const canBuy = canManageOa() || state.permissions.has("purchase:edit");
  const data = await apiRequest("/api/oa/restock");
  const items = data.items || [];

  slot.innerHTML = `
    <div class="panel overflow-hidden">
      <div class="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border-subtle);">
        <div>
          <h3 class="text-sm font-bold m-0">次日采购待办清单（缺货与耗材提报）</h3>
          <p class="text-xs m-0 mt-0.5 num" style="color: var(--ink-muted);">当前待采购 ${data.pending_count || 0} 项</p>
        </div>
        <button type="button" id="rs-new-btn" class="btn btn-sm btn-primary">+ 新增缺货提报</button>
      </div>
      <div class="data-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>品名</th>
              <th>分类</th>
              <th>紧迫度</th>
              <th>状态</th>
              <th>提报人 / 时间</th>
              <th>备注</th>
              <th class="text-right">核销</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (r) => `
                <tr>
                  <td class="font-bold">${escapeHtml(r.item_name)}</td>
                  <td><span class="badge badge-neutral">${escapeHtml(r.category)}</span></td>
                  <td><span class="badge ${r.urgency === "urgent" ? "badge-crimson" : "badge-neutral"}">${r.urgency === "urgent" ? "急需" : "常规"}</span></td>
                  <td><span class="badge ${r.status === "PURCHASED" ? "badge-emerald" : "badge-amber"}">${r.status === "PURCHASED" ? "已采购" : "待采购"}</span></td>
                  <td class="text-xs num">${escapeHtml(r.reported_by_name)}<br/><span style="color: var(--ink-muted);">${escapeHtml(r.created_at)}</span></td>
                  <td class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(r.note || "-")}</td>
                  <td class="text-right">
                    ${
                      r.status === "PENDING" && canBuy
                        ? `<button type="button" class="btn btn-sm btn-emerald" data-rs-done="${r.id}">已采购</button>`
                        : r.status === "PURCHASED"
                        ? `<span class="text-xs num" style="color: var(--emerald-ink);">${escapeHtml(r.purchased_by_name)}</span>`
                        : `<span class="text-xs" style="color: var(--ink-muted);">待采购</span>`
                    }
                  </td>
                </tr>`
              )
              .join("") || `<tr><td colspan="7" class="text-center py-8 text-xs" style="color: var(--ink-muted);">暂无缺货或耗材提报</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  slot.querySelector("#rs-new-btn")?.addEventListener("click", () => openRestockModal(() => renderRestockTab(slot)));
  slot.querySelectorAll("[data-rs-done]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/oa/restock/${btn.dataset.rsDone}/purchase`, { method: "POST" });
        toast("已核销为已采购", "ok");
        await refreshGlobalMeta();
        await renderRestockTab(slot);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}
