// Same-origin API helper. In development Vite proxies /api to the server on :5000.
export async function api(path, { method = "GET", body, token } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error("Cannot reach the server. Check your connection and try again."), { status: 0 });
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty or non-JSON body */ }
  if (!res.ok) throw Object.assign(new Error(data?.error || `Request failed (${res.status}).`), { status: res.status });
  return data;
}

// localStorage/sessionStorage can throw (private mode, blocked cookies), so wrap them.
const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

export const loadPlayer = () => safe(() => JSON.parse(localStorage.getItem("cd_player")) || null, null);
export const savePlayer = (p) => safe(() => localStorage.setItem("cd_player", JSON.stringify(p)));
export const clearPlayer = () => safe(() => localStorage.removeItem("cd_player"));

export const loadAdminToken = () => safe(() => sessionStorage.getItem("cd_admin") || "", "");
export const saveAdminToken = (t) => safe(() => (t ? sessionStorage.setItem("cd_admin", t) : sessionStorage.removeItem("cd_admin")));
