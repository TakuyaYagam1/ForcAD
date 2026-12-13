const tokenKey = "skills.access_token";
const expiryKey = "skills.access_expiry";
const accountKey = "skills.account";
const pageRequests = new AbortController();
const sessionRequests = new AbortController();
export const sessionSignal = sessionRequests.signal;

window.addEventListener("pagehide", () => {
  pageRequests.abort();
  sessionRequests.abort();
});

let accessToken = sessionStorage.getItem(tokenKey) || "";
let expiresAt = Number(sessionStorage.getItem(expiryKey) || 0);
let refreshFlight = null;

export class ApiError extends Error {
  constructor(status, payload, requestId) {
    const message = payload?.message || payload?.error || "The request could not be completed.";
    const fields = payload?.fields
      ? Object.entries(payload.fields).map(([field, errors]) => `${field}: ${errors.join(", ")}`).join("; ")
      : "";
    const id = payload?.request_id || requestId || "";
    super(`${message}${fields ? ` (${fields})` : ""}`);
    this.name = "ApiError";
    this.status = status;
    this.requestId = id;
  }
}

export async function resumeSession() {
  const account = sessionStorage.getItem(accountKey);
  if (!accessToken && !account) return false;
  const user = await request("/api/v1/me");
  if (!user?.id || (account && user.id !== account)) return false;
  if (!account) {
    clearPreferences();
    sessionStorage.setItem(accountKey, user.id);
  }
  return true;
}

export function saveSession(session) {
  if (!session || typeof session.access_token !== "string" || !session.access_token) {
    throw new Error("The session response did not include an access token.");
  }
  if (!session.user?.id) throw new Error("The session response did not identify an account.");
  accessToken = session.access_token;
  expiresAt = Date.now() + Number(session.expires_in || 0) * 1000;
  sessionStorage.setItem(tokenKey, accessToken);
  sessionStorage.setItem(expiryKey, String(expiresAt));
  sessionStorage.setItem(accountKey, session.user.id);
}

function clearPreferences() {
  sessionStorage.removeItem("skills.organization");
  sessionStorage.removeItem("skills.view");
}

export function clearSession() {
  if (sessionSignal.aborted) return;
  accessToken = "";
  expiresAt = 0;
  sessionStorage.removeItem(tokenKey);
  sessionStorage.removeItem(expiryKey);
  sessionStorage.removeItem(accountKey);
  clearPreferences();
  sessionRequests.abort();
}

function makeRequestId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function send(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("Accept", "application/json");
  const requestId = makeRequestId();
  headers.set("X-Request-ID", requestId);
  const init = {
    method: options.method || "GET",
    headers,
    credentials: "include",
    signal: options.signal || sessionSignal,
  };
  if (accessToken && options.auth !== false) headers.set("Authorization", `Bearer ${accessToken}`);
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      init.body = options.body;
    } else {
      headers.set("Content-Type", "application/json");
      init.body = JSON.stringify(options.body);
    }
  }

  const response = await fetch(path, init);
  const responseRequestId = response.headers.get("X-Request-ID") || requestId;
  if (response.status === 204) {
    init.signal.throwIfAborted();
    return null;
  }

  const type = response.headers.get("Content-Type") || "";
  let payload = null;
  if (type.includes("application/json")) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  } else {
    payload = await response.text();
  }
  init.signal.throwIfAborted();
  if (!response.ok) throw new ApiError(response.status, payload, responseRequestId);
  return payload;
}

export function postAuth(action, body) {
  return send(`/api/v1/auth/${action}`, {
    method: "POST",
    auth: false,
    body,
    signal: AbortSignal.any([pageRequests.signal, AbortSignal.timeout(15000)]),
  });
}

export async function logout() {
  clearSession();
  if (refreshFlight) await refreshFlight.catch(() => {});
  await postAuth("logout");
}

async function refreshSession() {
  sessionSignal.throwIfAborted();
  if (refreshFlight) return refreshFlight;
  refreshFlight = (async () => {
    try {
      const session = await postAuth("refresh");
      sessionSignal.throwIfAborted();
      if (session.user?.id !== sessionStorage.getItem(accountKey)) {
        throw new Error("Sign in again to continue.");
      }
      saveSession(session);
      return session;
    } catch (error) {
      clearSession();
      throw error;
    } finally {
      refreshFlight = null;
    }
  })();
  return refreshFlight;
}

export async function request(path, options = {}) {
  sessionSignal.throwIfAborted();
  const auth = options.auth !== false;
  const retry = options.retry !== false;
  if (auth && retry && (!accessToken || (expiresAt && Date.now() >= expiresAt - 10000))) {
    await refreshSession();
  }
  try {
    return await send(path, { ...options, auth });
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401 || !auth) throw error;
    if (!retry) {
      clearSession();
      throw error;
    }
    await refreshSession();
    return request(path, { ...options, retry: false });
  }
}
