import { apiRequest, escapeHtml, fmtMoney } from "/static/js/api.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";
import { closeModal, openModal, state, toast } from "/static/js/state.js?v=4.2.0";

const MODULE_LABELS = {
  auth: "账号与登录",
  oa: "门店协同 OA",
  purchase: "食品进货台账",
  pricing: "商品定价中心",
  snacks: "零食管理",
  settlement: "打烊对账",
  inventory: "鲜度报损",
  pnl: "月度损益",
  settings: "门店设置",
};

let auditState = {
  actor: "",
  module: "",
  start_date: "",
  end_date: "",
  page: 1,
};

function countModuleSummary(perms, permTree) {
  const set = new Set(perms || []);
  const hitMods = [];
  for (const g of permTree || []) {
    if (g.permissions.some((p) => set.has(p.key))) {
      hitMods.push(g.label.replace(/（.*）/, ""));
    }
  }
  if (!hitMods.length) return "无页面权限";
  return hitMods.length <= 4 ? hitMods.join(" / ") : `${hitMods.slice(0, 4).join(" / ")} 等 ${hitMods.length} 项`;
}

function openUserEditorModal({ user, permTree, rolePresets, onSaved }) {
  const isEdit = Boolean(user);
  const isSelf = isEdit && Number(user.id) === Number(state.user?.id);
  const initRole = isEdit ? user.role : "staff";
  const initPerms = new Set(isEdit ? user.permissions || [] : []);

  const presetBtnsHtml = (rolePresets || [])
    .map(
      (pr) => `
      <button type="button" class="btn btn-sm btn-outline" data-apply-preset="${escapeHtml(pr.key)}" title="${escapeHtml(pr.description)}">
        ${escapeHtml(pr.label)}
      </button>`
    )
    .join("");

  const matrixHtml = (permTree || [])
    .map((group) => {
      const checks = group.permissions
        .map(
          (p) => `
          <label class="perm-check">
            <input type="checkbox" class="perm-item-cb" data-mod="${escapeHtml(group.module)}" value="${escapeHtml(p.key)}" ${initPerms.has(p.key) ? "checked" : ""} />
            <span>${escapeHtml(p.label)}</span>
          </label>`
        )
        .join("");
      return `
        <div class="perm-matrix-group">
          <div class="flex flex-wrap items-start justify-between gap-2 mb-2">
            <div>
              <div class="text-xs font-bold">${escapeHtml(group.label)}</div>
              <div class="text-[11px]" style="color: var(--ink-muted);">${escapeHtml(group.description)}</div>
            </div>
            <button type="button" class="pl-mini-link" data-mod-toggle="${escapeHtml(group.module)}">本组全选/反选</button>
          </div>
          <div class="flex flex-wrap gap-x-4 gap-y-2">${checks}</div>
        </div>
      `;
    })
    .join("");

  openModal(
    isEdit ? `配置账号与权限：${user.username}` : "新建人员 / 设备账号",
    `
    <form id="oa-user-form" class="flex flex-col gap-4">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label" for="oa-username">登录账号（2 到 32 位英文/数字）</label>
          <input id="oa-username" type="text" required class="field-input num" value="${escapeHtml(isEdit ? user.username : "")}" ${isEdit ? "disabled" : ""} placeholder="例如 cashier1 / pad_front" />
        </div>
        <div class="field-group">
          <label class="field-label" for="oa-display-name">人员姓名 / 设备名称</label>
          <input id="oa-display-name" type="text" required class="field-input" value="${escapeHtml(isEdit ? user.display_name : "")}" placeholder="例如 前台收银Pad / 小李" />
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        ${
          isEdit
            ? ""
            : `
          <div class="field-group">
            <label class="field-label" for="oa-password">初始密码（至少 6 位）</label>
            <input id="oa-password" type="password" required minlength="6" maxlength="64" class="field-input" placeholder="设置初始密码" autocomplete="new-password" />
          </div>`
        }
        <div class="field-group">
          <label class="field-label" for="oa-role">账号身份</label>
          <select id="oa-role" class="field-select" ${isSelf ? "disabled" : ""}>
            <option value="staff" ${initRole !== "admin" ? "selected" : ""}>普通账号（按权限勾选生效）</option>
            <option value="admin" ${initRole === "admin" ? "selected" : ""}>管理员（全权 + 可进本管理页）</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="oa-role-label">岗位标签</label>
          <input id="oa-role-label" type="text" class="field-input" value="${escapeHtml(isEdit ? user.role_label : "店员 / 收银员")}" placeholder="例如 财务 / 采购 / 收银员" />
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label" for="oa-hourly-rate">兼职时薪（元/小时，用于考勤算薪）</label>
          <input id="oa-hourly-rate" type="number" step="0.01" min="0" class="field-input num" value="${escapeHtml(isEdit ? user.hourly_rate || 0 : 0)}" />
        </div>
        <div class="flex flex-col justify-end gap-1.5 text-xs pb-1">
          <label class="inline-flex items-center gap-2 cursor-pointer">
            <input id="oa-trusted-device" type="checkbox" ${isEdit && user.allow_trusted_device ? "checked" : ""} ${initRole === "admin" ? "disabled" : ""} />
            <span>允许受信任设备 7 天免重登（仅普通账号）</span>
          </label>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label" for="oa-health-no">健康证编号（选填）</label>
          <input id="oa-health-no" type="text" class="field-input num" value="${escapeHtml(isEdit ? user.health_cert_no || "" : "")}" placeholder="如：CZ2026001234" />
        </div>
        <div class="field-group">
          <label class="field-label" for="oa-health-exp">健康证到期日（提前 30 天预警）</label>
          <input id="oa-health-exp" type="date" class="field-input num" value="${escapeHtml(isEdit ? user.health_cert_expiry || "" : "")}" />
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-4 text-xs">
        <label class="inline-flex items-center gap-2 cursor-pointer">
          <input id="oa-active" type="checkbox" ${!isEdit || user.is_active ? "checked" : ""} ${isSelf ? "disabled" : ""} />
          <span>允许登录（取消勾选将立即停用并下线）</span>
        </label>
        <label class="inline-flex items-center gap-2 cursor-pointer">
          <input id="oa-must-change" type="checkbox" ${isEdit && user.must_change_password ? "checked" : ""} />
          <span>下次登录强制修改密码</span>
        </label>
      </div>

      <div class="field-group">
        <label class="field-label" for="oa-note">备注说明（选填）</label>
        <input id="oa-note" type="text" class="field-input" value="${escapeHtml(isEdit ? user.note || "" : "")}" placeholder="例如 仅用于前台收银台扫码入库" />
      </div>

      <div class="border-t pt-3 flex flex-col gap-3" style="border-color: var(--border-subtle);">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-bold">岗位权限模板（一键填充）</span>
          <div class="flex gap-2">
            <button type="button" id="oa-perm-all" class="pl-mini-link">全部勾选</button>
            <button type="button" id="oa-perm-none" class="pl-mini-link">清空</button>
          </div>
        </div>
        <div class="flex flex-wrap gap-1.5">${presetBtnsHtml}</div>

        <div id="oa-admin-note" class="panel-amber px-3 py-2 text-xs ${initRole === "admin" ? "" : "hidden"}" style="color: var(--amber-ink);">
          管理员账号自动拥有全部业务页面、成本毛利可见性、功能操作以及「账号与权限管理」后台访问权限；且始终保持严格会话策略。
        </div>

        <div id="oa-perm-matrix" class="flex flex-col gap-2.5 max-h-[280px] overflow-y-auto pr-1 ${initRole === "admin" ? "opacity-50 pointer-events-none" : ""}">
          ${matrixHtml}
        </div>
      </div>

      <div class="flex justify-end gap-2 pt-2 border-t" style="border-color: var(--border-subtle);">
        <button type="button" id="oa-cancel-btn" class="btn btn-outline">取消</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "保存账号与权限" : "创建账号"}</button>
      </div>
    </form>
    `,
    "780px"
  );

  const roleSel = document.getElementById("oa-role");
  const labelInp = document.getElementById("oa-role-label");
  const matrixEl = document.getElementById("oa-perm-matrix");
  const adminNote = document.getElementById("oa-admin-note");
  const trustedCb = document.getElementById("oa-trusted-device");

  function syncRoleUi() {
    const isAdminRole = roleSel?.value === "admin";
    adminNote?.classList.toggle("hidden", !isAdminRole);
    matrixEl?.classList.toggle("opacity-50", isAdminRole);
    matrixEl?.classList.toggle("pointer-events-none", isAdminRole);
    if (trustedCb) {
      trustedCb.disabled = isAdminRole;
      if (isAdminRole) trustedCb.checked = false;
    }
    if (isAdminRole) {
      matrixEl?.querySelectorAll(".perm-item-cb").forEach((cb) => {
        cb.checked = true;
      });
    }
  }

  function applyCheckedSet(keys) {
    const set = new Set(keys || []);
    matrixEl?.querySelectorAll(".perm-item-cb").forEach((cb) => {
      cb.checked = set.has(cb.value);
    });
  }

  matrixEl?.querySelectorAll(".perm-item-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      const mod = cb.dataset.mod;
      const viewKey = `${mod}:view`;
      const hasView = Boolean(matrixEl.querySelector(`.perm-item-cb[value="${viewKey}"]`));
      if (hasView) {
        if (cb.checked && cb.value !== viewKey) {
          matrixEl.querySelector(`.perm-item-cb[value="${viewKey}"]`).checked = true;
        } else if (!cb.checked && cb.value === viewKey) {
          matrixEl.querySelectorAll(`.perm-item-cb[data-mod="${mod}"]`).forEach((other) => {
            other.checked = false;
          });
        }
      }
    });
  });

  document.querySelectorAll("[data-mod-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mod = btn.dataset.modToggle;
      const list = Array.from(matrixEl?.querySelectorAll(`.perm-item-cb[data-mod="${mod}"]`) || []);
      const allOn = list.every((cb) => cb.checked);
      list.forEach((cb) => {
        cb.checked = !allOn;
      });
    });
  });

  document.querySelectorAll("[data-apply-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.applyPreset;
      const preset = (rolePresets || []).find((p) => p.key === key);
      if (!preset) return;
      if (!isSelf && roleSel) roleSel.value = preset.role;
      if (labelInp) labelInp.value = preset.label;
      applyCheckedSet(preset.permissions);
      syncRoleUi();
    });
  });

  document.getElementById("oa-perm-all")?.addEventListener("click", () => {
    matrixEl?.querySelectorAll(".perm-item-cb").forEach((cb) => {
      cb.checked = true;
    });
  });
  document.getElementById("oa-perm-none")?.addEventListener("click", () => {
    matrixEl?.querySelectorAll(".perm-item-cb").forEach((cb) => {
      cb.checked = false;
    });
  });

  roleSel?.addEventListener("change", syncRoleUi);
  document.getElementById("oa-cancel-btn")?.addEventListener("click", closeModal);

  document.getElementById("oa-user-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const selectedPerms = Array.from(matrixEl?.querySelectorAll(".perm-item-cb:checked") || []).map((cb) => cb.value);
    const roleVal = roleSel?.value || initRole;
    const payload = {
      display_name: document.getElementById("oa-display-name").value.trim(),
      role: roleVal,
      role_label: document.getElementById("oa-role-label").value.trim(),
      permissions: selectedPerms,
      is_active: Boolean(document.getElementById("oa-active")?.checked),
      must_change_password: Boolean(document.getElementById("oa-must-change")?.checked),
      hourly_rate: Math.max(0, Number(document.getElementById("oa-hourly-rate")?.value || 0)),
      allow_trusted_device: roleVal !== "admin" && Boolean(document.getElementById("oa-trusted-device")?.checked),
      health_cert_no: document.getElementById("oa-health-no")?.value.trim() || "",
      health_cert_expiry: document.getElementById("oa-health-exp")?.value || "",
      note: document.getElementById("oa-note").value.trim(),
    };
    try {
      if (isEdit) {
        await apiRequest(`/api/admin/users/${user.id}`, { method: "PUT", body: payload });
        toast(`已更新账号【${user.username}】权限配置，立即生效`, "ok");
      } else {
        payload.username = document.getElementById("oa-username").value.trim();
        payload.password = document.getElementById("oa-password").value;
        await apiRequest("/api/admin/users", { method: "POST", body: payload });
        toast(`已创建账号【${payload.username}】`, "ok");
      }
      closeModal();
      await onSaved?.();
    } catch (err) {
      toast(err.message || "保存账号失败", "error");
    }
  });
}

function openResetPasswordModal(user, onSaved) {
  openModal(
    `重置密码：${user.username}`,
    `
    <form id="oa-reset-pwd-form" class="flex flex-col gap-3.5">
      <div class="text-xs" style="color: var(--ink-secondary);">
        重置后将立即踢下线 <strong>${escapeHtml(user.display_name)}</strong> 在其他设备上的会话。
      </div>
      <div class="field-group">
        <label class="field-label" for="oa-rp-new">新密码（6 到 64 位）</label>
        <input id="oa-rp-new" type="password" required minlength="6" maxlength="64" class="field-input" placeholder="输入新的临时或正式密码" autocomplete="new-password" />
      </div>
      <label class="inline-flex items-center gap-2 text-xs cursor-pointer">
        <input id="oa-rp-must" type="checkbox" checked />
        <span>要求对方下次登录后立即修改密码</span>
      </label>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-outline" id="oa-rp-cancel">取消</button>
        <button type="submit" class="btn btn-primary">确认重置密码</button>
      </div>
    </form>
    `,
    "440px"
  );
  document.getElementById("oa-rp-cancel")?.addEventListener("click", closeModal);
  document.getElementById("oa-reset-pwd-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/admin/users/${user.id}/reset-password`, {
        method: "POST",
        body: {
          new_password: document.getElementById("oa-rp-new").value,
          must_change_password: Boolean(document.getElementById("oa-rp-must")?.checked),
        },
      });
      closeModal();
      toast(`已重置【${user.username}】密码`, "ok");
      await onSaved?.();
    } catch (err) {
      toast(err.message || "重置密码失败", "error");
    }
  });
}

export async function renderAdminView() {
  const root = document.getElementById("view-root");
  if (!root) return;
  if (!state.isAdmin) {
    root.innerHTML = `<section class="panel p-8 text-center text-sm font-semibold" style="color: var(--crimson-ink);">仅管理员账号可访问「账号与权限管理」</section>`;
    return;
  }

  const aq = new URLSearchParams({
    actor: auditState.actor,
    module: auditState.module,
    start_date: auditState.start_date,
    end_date: auditState.end_date,
    page: String(auditState.page),
    page_size: "25",
  });
  const [usersData, auditData] = await Promise.all([
    apiRequest("/api/admin/users"),
    apiRequest(`/api/admin/business-audit-logs?${aq.toString()}`),
  ]);

  const users = usersData.users || [];
  const summary = usersData.summary || {};
  const permTree = usersData.permissions_tree || [];
  const rolePresets = usersData.role_presets || [];
  const logs = auditData.logs || [];

  const renderRows = (keyword = "") => {
    const kw = keyword.trim().toLowerCase();
    const list = kw
      ? users.filter(
          (u) =>
            u.username.toLowerCase().includes(kw) ||
            (u.display_name || "").toLowerCase().includes(kw) ||
            (u.role_label || "").toLowerCase().includes(kw)
        )
      : users;
    if (!list.length) {
      return `<tr><td colspan="7" class="text-center py-8 text-xs" style="color: var(--ink-muted);">未找到匹配账号</td></tr>`;
    }
    return list
      .map((u) => {
        const isSelf = Number(u.id) === Number(state.user?.id);
        const canFin = u.role === "admin" || (u.permissions || []).includes("view_cost_and_margin");
        const statusBadge = !u.is_active
          ? `<span class="badge badge-crimson">已停用</span>`
          : u.must_change_password
          ? `<span class="badge badge-amber">待改密</span>`
          : `<span class="badge badge-emerald">正常启用</span>`;
        const roleBadge =
          u.role === "admin"
            ? `<span class="badge badge-crimson">管理员</span>`
            : `<span class="badge badge-neutral">${escapeHtml(u.role_label || "普通账号")}</span>`;
        const permSummary =
          u.role === "admin" ? "全站全部页面与操作 + 管理后台" : countModuleSummary(u.permissions, permTree);
        return `
          <tr>
            <td>
              <div class="font-bold num">${escapeHtml(u.username)} ${isSelf ? '<span class="badge badge-brand ml-1">当前</span>' : ""}</div>
              <div class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(u.display_name)}</div>
              <div class="text-[11px] num mt-0.5" style="color: var(--ink-muted);">
                ${u.hourly_rate > 0 ? `时薪 ${fmtMoney(u.hourly_rate)}/h · ` : ""}${canFin ? "成本毛利可见" : "财务已脱敏"}${u.allow_trusted_device ? " · 允许7天免登" : ""}${u.health_cert_expiry ? ` · 健康证至 ${escapeHtml(u.health_cert_expiry)}` : ""}
              </div>
            </td>
            <td>${roleBadge}</td>
            <td class="text-xs" style="max-width: 240px;">
              <div>${escapeHtml(permSummary)}</div>
              <div class="num mt-0.5" style="color: var(--ink-muted);">共 ${(u.permissions || []).length} 项细粒度权限</div>
            </td>
            <td>${statusBadge}</td>
            <td class="num text-xs">
              ${u.active_sessions > 0 ? `<span class="badge badge-emerald num">${u.active_sessions} 在线</span>` : `<span style="color: var(--ink-muted);">离线</span>`}
            </td>
            <td class="num text-xs" style="color: var(--ink-secondary);">${escapeHtml(u.last_login_at || "尚未登录")}</td>
            <td class="text-right whitespace-nowrap">
              <div class="inline-flex flex-wrap justify-end gap-1">
                <button type="button" class="btn btn-sm btn-outline" data-oa-edit="${u.id}">配置权限</button>
                <button type="button" class="btn btn-sm btn-outline" data-oa-reset="${u.id}">重置密码</button>
                ${
                  u.active_sessions > 0 && !isSelf
                    ? `<button type="button" class="btn btn-sm btn-amber" data-oa-kick="${u.id}">下线</button>`
                    : ""
                }
                ${
                  isSelf
                    ? ""
                    : `<button type="button" class="btn btn-sm btn-danger" data-oa-del="${u.id}" data-uname="${escapeHtml(u.username)}">删除</button>`
                }
              </div>
            </td>
          </tr>
        `;
      })
      .join("");
  };

  const logRows = logs.length
    ? logs
        .map(
          (l) => `
          <tr>
            <td class="num text-xs whitespace-nowrap" style="color: var(--ink-muted);">${escapeHtml(l.created_at)}</td>
            <td class="text-xs"><span class="font-semibold">${escapeHtml(l.actor_name || l.actor_username)}</span><div class="num text-[11px]" style="color: var(--ink-muted);">${escapeHtml(l.actor_username)}</div></td>
            <td><span class="badge badge-brand">${escapeHtml(MODULE_LABELS[l.module] || l.module)}</span></td>
            <td><span class="badge ${String(l.action).includes("del") || String(l.action).includes("reject") || String(l.action).includes("failed") ? "badge-crimson" : "badge-neutral"} num">${escapeHtml(l.action)}</span></td>
            <td class="text-xs font-semibold">${escapeHtml(l.target || "-")}</td>
            <td class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(l.summary || "")}</td>
            <td class="num text-xs" style="color: var(--ink-muted);">${escapeHtml(l.client_ip || "-")}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="7" class="text-center py-6 text-xs" style="color: var(--ink-muted);">无匹配的审计日志记录</td></tr>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-6">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">账号与权限管理</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            配置人员/设备账号、财务成本毛利可见性脱敏开关、兼职时薪、受信任设备免重登与不可删除的全量业务审计日志。
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2.5">
          <button type="button" id="oa-refresh-btn" class="btn btn-outline">
            ${icon("refresh", 15)}
            <span>刷新列表</span>
          </button>
          <button type="button" id="oa-create-btn" class="btn btn-primary">
            ${icon("plus", 15)}
            <span>新增账号</span>
          </button>
        </div>
      </div>

      <div class="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <div class="panel p-4"><div class="text-xs font-semibold" style="color: var(--ink-secondary);">账号总数</div><div class="text-2xl font-bold num mt-1">${summary.total_users || 0}</div></div>
        <div class="panel p-4"><div class="text-xs font-semibold" style="color: var(--emerald-ink);">正常启用</div><div class="text-2xl font-bold num mt-1" style="color: var(--emerald-ink);">${summary.active_users || 0}</div></div>
        <div class="panel p-4"><div class="text-xs font-semibold" style="color: var(--crimson-ink);">启用管理员</div><div class="text-2xl font-bold num mt-1" style="color: var(--crimson-ink);">${summary.admin_users || 0}</div></div>
        <div class="panel p-4"><div class="text-xs font-semibold" style="color: var(--brand-orange-hover);">当前在线会话</div><div class="text-2xl font-bold num mt-1" style="color: var(--brand-orange-hover);">${summary.active_sessions || 0}</div></div>
      </div>

      <div class="panel overflow-hidden">
        <div class="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border-subtle);">
          <div class="flex items-center gap-2">
            <h3 class="text-sm font-bold m-0">人员与设备账号清单</h3>
            <span class="badge badge-neutral num">${users.length} 个</span>
          </div>
          <input id="oa-search-input" type="search" class="field-input" style="max-width: 260px;" placeholder="搜索账号 / 姓名 / 岗位" />
        </div>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>账号 / 姓名 / 配置</th>
                <th>角色</th>
                <th>授权范围</th>
                <th>状态</th>
                <th>会话</th>
                <th>最近登录</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody id="oa-users-tbody">${renderRows("")}</tbody>
          </table>
        </div>
      </div>

      <div class="panel overflow-hidden">
        <div class="px-5 py-4 border-b flex flex-wrap items-end justify-between gap-3" style="border-color: var(--border-subtle);">
          <div>
            <h3 class="text-sm font-bold m-0">全量业务审计日志（永久留痕，不可删除）</h3>
            <p class="text-xs m-0 mt-0.5 num" style="color: var(--ink-muted);">共 ${auditData.total || 0} 条 · 第 ${auditData.page}/${auditData.total_pages} 页</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <input id="au-actor" type="text" class="field-input text-xs" style="width: 130px;" value="${escapeHtml(auditState.actor)}" placeholder="操作人" />
            <select id="au-module" class="field-select text-xs" style="width: 130px;">
              <option value="">全部模块</option>
              ${Object.entries(MODULE_LABELS)
                .map(([k, v]) => `<option value="${k}" ${auditState.module === k ? "selected" : ""}>${v}</option>`)
                .join("")}
            </select>
            <input id="au-start" type="date" class="field-input num text-xs" style="width: 135px;" value="${escapeHtml(auditState.start_date)}" />
            <input id="au-end" type="date" class="field-input num text-xs" style="width: 135px;" value="${escapeHtml(auditState.end_date)}" />
            <button type="button" id="au-filter-btn" class="btn btn-sm btn-primary">筛选</button>
          </div>
        </div>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>操作人</th>
                <th>模块</th>
                <th>动作</th>
                <th>目标</th>
                <th>变更摘要</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>${logRows}</tbody>
          </table>
        </div>
        <div class="px-5 py-3 border-t flex items-center justify-end gap-2" style="border-color: var(--border-subtle);">
          <button type="button" id="au-prev-page" class="btn btn-sm btn-outline" ${auditData.page <= 1 ? "disabled" : ""}>上一页</button>
          <span class="text-xs num" style="color: var(--ink-muted);">${auditData.page} / ${auditData.total_pages}</span>
          <button type="button" id="au-next-page" class="btn btn-sm btn-outline" ${auditData.page >= auditData.total_pages ? "disabled" : ""}>下一页</button>
        </div>
      </div>
    </section>
  `;

  const bindRowButtons = () => {
    const tbody = document.getElementById("oa-users-tbody");
    tbody?.querySelectorAll("[data-oa-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const u = users.find((x) => Number(x.id) === Number(btn.dataset.oaEdit));
        if (u) openUserEditorModal({ user: u, permTree, rolePresets, onSaved: renderAdminView });
      });
    });
    tbody?.querySelectorAll("[data-oa-reset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const u = users.find((x) => Number(x.id) === Number(btn.dataset.oaReset));
        if (u) openResetPasswordModal(u, renderAdminView);
      });
    });
    tbody?.querySelectorAll("[data-oa-kick]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const uid = btn.dataset.oaKick;
        try {
          const res = await apiRequest(`/api/admin/users/${uid}/kick`, { method: "POST" });
          toast(`已强制下线 ${res.kicked} 个会话`, "ok");
          await renderAdminView();
        } catch (err) {
          toast(err.message || "下线失败", "error");
        }
      });
    });
    tbody?.querySelectorAll("[data-oa-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const uid = btn.dataset.oaDel;
        const uname = btn.dataset.uname;
        if (!window.confirm(`确定删除账号【${uname}】？删除后该账号无法再登录。`)) return;
        try {
          await apiRequest(`/api/admin/users/${uid}`, { method: "DELETE" });
          toast(`已删除账号【${uname}】`, "ok");
          await renderAdminView();
        } catch (err) {
          toast(err.message || "删除失败", "error");
        }
      });
    });
  };

  bindRowButtons();
  document.getElementById("oa-refresh-btn")?.addEventListener("click", renderAdminView);
  document.getElementById("oa-create-btn")?.addEventListener("click", () => {
    openUserEditorModal({ user: null, permTree, rolePresets, onSaved: renderAdminView });
  });
  document.getElementById("oa-search-input")?.addEventListener("input", (e) => {
    const tbody = document.getElementById("oa-users-tbody");
    if (tbody) {
      tbody.innerHTML = renderRows(e.target.value || "");
      bindRowButtons();
    }
  });
  document.getElementById("au-filter-btn")?.addEventListener("click", () => {
    auditState.actor = document.getElementById("au-actor")?.value.trim() || "";
    auditState.module = document.getElementById("au-module")?.value || "";
    auditState.start_date = document.getElementById("au-start")?.value || "";
    auditState.end_date = document.getElementById("au-end")?.value || "";
    auditState.page = 1;
    renderAdminView();
  });
  document.getElementById("au-prev-page")?.addEventListener("click", () => {
    if (auditState.page > 1) {
      auditState.page -= 1;
      renderAdminView();
    }
  });
  document.getElementById("au-next-page")?.addEventListener("click", () => {
    if (auditState.page < (auditData.total_pages || 1)) {
      auditState.page += 1;
      renderAdminView();
    }
  });
}
