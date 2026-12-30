// Unified REST client & currency/number formatters

let authHooks = {
  onUnauthorized: null,
  onPasswordChangeRequired: null,
};

export function setAuthHooks(hooks = {}) {
  authHooks = {
    onUnauthorized: typeof hooks.onUnauthorized === "function" ? hooks.onUnauthorized : null,
    onPasswordChangeRequired:
      typeof hooks.onPasswordChangeRequired === "function" ? hooks.onPasswordChangeRequired : null,
  };
}

export async function apiRequest(path, options = {}) {
  const cfg = {
    method: options.method || "GET",
    credentials: "same-origin",
    headers: { ...(options.headers || {}) },
  };
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      cfg.body = options.body;
    } else {
      cfg.headers["Content-Type"] = "application/json";
      cfg.body = JSON.stringify(options.body);
    }
  }
  const resp = await fetch(path, cfg);
  let payload = null;
  const contentType = resp.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    payload = await resp.json();
  } else {
    const txt = await resp.text();
    payload = { detail: txt };
  }
  if (!resp.ok) {
    const msg = payload?.detail || payload?.message || `请求失败 (HTTP ${resp.status})`;
    const errText = typeof msg === "string" ? msg : JSON.stringify(msg);
    if (
      resp.status === 401 &&
      !path.startsWith("/api/auth/login") &&
      !path.startsWith("/api/auth/status") &&
      !options.skipAuthRedirect
    ) {
      authHooks.onUnauthorized?.(errText);
    } else if (
      resp.status === 403 &&
      payload?.code === "PASSWORD_CHANGE_REQUIRED" &&
      !options.skipAuthRedirect
    ) {
      authHooks.onPasswordChangeRequired?.(errText);
    }
    const err = new Error(errText);
    err.status = resp.status;
    err.code = payload?.code || "";
    throw err;
  }
  return payload;
}

const rmbFmt = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function fmtMoney(val, withSymbol = true) {
  const num = Number(val || 0);
  const sign = num < 0 ? "-" : "";
  const formatted = rmbFmt.format(Math.abs(num));
  return withSymbol ? `${sign}¥${formatted}` : `${sign}${formatted}`;
}

export function fmtNum(val, digits = 2) {
  return Number(val || 0).toFixed(digits);
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
