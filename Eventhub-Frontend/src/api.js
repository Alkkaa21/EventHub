import {
  ApiError,
  SESSION_EXPIRED_MESSAGE,
  setSessionExpiredNotice,
} from "./errors";

export const API_BASE =
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000";
const REFRESH_URL = `${API_BASE}/accounts/token/refresh/`;

// Shared promise: while a refresh is in flight, every 401 waits for the same one.
let refreshPromise = null;

export function getAccessToken() {
  return localStorage.getItem("access") || sessionStorage.getItem("access");
}

export function getRefreshToken() {
  return localStorage.getItem("refresh") || sessionStorage.getItem("refresh");
}

export function clearAuthTokens() {
  localStorage.removeItem("access");
  localStorage.removeItem("refresh");
  sessionStorage.removeItem("access");
  sessionStorage.removeItem("refresh");
}

export function setAuthTokens(access, refresh, rememberMe = true) {
  clearAuthTokens();
  const storage = rememberMe ? localStorage : sessionStorage;
  storage.setItem("access", access);
  storage.setItem("refresh", refresh);
}

function updateStoredTokens(access, refresh = null) {
  const storage = localStorage.getItem("refresh")
    ? localStorage
    : sessionStorage;
  storage.setItem("access", access);
  if (refresh) {
    storage.setItem("refresh", refresh);
  }
}

function clearSessionAndRedirect() {
  clearAuthTokens();
  setSessionExpiredNotice(SESSION_EXPIRED_MESSAGE);
  window.location.href = "/login";
}

async function refreshAccessToken() {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const refresh = getRefreshToken();
    if (!refresh) throw new Error("NO_REFRESH_TOKEN");

    const response = await fetch(REFRESH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh }),
    });

    if (!response.ok) throw new Error("REFRESH_REJECTED");

    const data = await response.json();
    // Refresh token only present if ROTATE_REFRESH_TOKENS is enabled in SimpleJWT
    updateStoredTokens(data.access, data.refresh || null);

    return data.access;
  })().finally(() => {
    refreshPromise = null; // allow future refreshes
  });

  return refreshPromise;
}

function sendRequest(url, options, token) {
  return fetch(url, {
    ...options,
    headers: {
      ...options.headers,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}

export async function apiFetch(url, options = {}) {
  const response = await sendRequest(url, options, getAccessToken());

  if (response.status !== 401) return response;

  // Access token rejected: try to refresh once, then retry once.
  let newToken;
  try {
    newToken = await refreshAccessToken();
  } catch (err) {
    if (
      err.message === "NO_REFRESH_TOKEN" ||
      err.message === "REFRESH_REJECTED"
    ) {
      clearSessionAndRedirect();
      throw new ApiError(SESSION_EXPIRED_MESSAGE, 401);
    }
    throw err; // network error: don't log the user out
  }

  const retryResponse = await sendRequest(url, options, newToken);
  if (retryResponse.status === 401) {
    clearSessionAndRedirect();
    throw new ApiError(SESSION_EXPIRED_MESSAGE, 401);
  }

  return retryResponse;
}