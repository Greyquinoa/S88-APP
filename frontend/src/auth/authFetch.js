// src/auth/authFetch.js — global fetch wrapper for the cookie-session model.
//
// Installed once (main.jsx) so every existing fetch() call to the API — including
// the ones scattered across components — sends the session cookie and, on
// state-changing requests, the CSRF token. Nothing secret is kept in JS-accessible
// storage: the session cookie is HttpOnly and the CSRF token lives only in memory.

const API_BASE = import.meta.env.VITE_API_BASE_URL || '';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

let csrfToken = '';
let onUnauthorized = () => {};
export const setCsrfToken = (t) => { csrfToken = t || ''; };
export const getCsrfToken = () => csrfToken; // for XMLHttpRequest, which the fetch wrapper doesn't cover
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

const isApiUrl = (url) => typeof url === 'string' &&
  (url.startsWith('/api/') || (API_BASE && url.startsWith(`${API_BASE}/api/`)));

async function isBadCsrf(res) {
  try { return (await res.clone().json())?.code === 'bad_csrf'; } catch { return false; }
}

// Re-reads the current session's CSRF token. Returns true if a token was obtained.
let refreshing = null;
export function refreshCsrfToken() {
  if (!refreshing) {
    refreshing = window.fetch(`${API_BASE}/api/auth/me`, { credentials: 'include' })
      .then(async (r) => {
        if (!r.ok) return false;
        const d = await r.json();
        if (!d?.csrfToken) return false;
        setCsrfToken(d.csrfToken);
        return true;
      })
      .catch(() => false)
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

export function installAuthFetch() {
  if (window.__authFetchInstalled) return;
  window.__authFetchInstalled = true;
  const original = window.fetch.bind(window);

  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url;
    if (!isApiUrl(url)) return original(input, init);

    const method = String(init.method || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
    const headers = new Headers(init.headers || (typeof input !== 'string' ? input.headers : undefined));
    if (!SAFE.has(method) && csrfToken) headers.set('X-CSRF-Token', csrfToken);

    let res = await original(input, { ...init, headers, credentials: 'include' });
    // Stale CSRF token (session replaced by a login in another tab, or token lost on
    // hot-reload): fetch the current one and retry once. Only for string URLs, since a
    // Request object's body can't be re-sent.
    if (res.status === 403 && !SAFE.has(method) && typeof input === 'string' && await isBadCsrf(res) && await refreshCsrfToken()) {
      headers.set('X-CSRF-Token', csrfToken);
      res = await original(input, { ...init, headers, credentials: 'include' });
    }
    // A 401 anywhere (except the login attempt itself) means the session is gone.
    if (res.status === 401 && !url.includes('/api/auth/login')) onUnauthorized();
    return res;
  };
}

// Small JSON helper for the auth/admin screens.
export async function apiJson(method, path, body) {
  const res = await fetch(`${API_BASE}/api${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const e = new Error(data?.error || `HTTP ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return data;
}
