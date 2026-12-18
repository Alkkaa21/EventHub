export const NETWORK_ERROR_MESSAGE = "Cannot connect to the server.";
export const SESSION_EXPIRED_MESSAGE =
  "Your session has expired. Please log in again.";
const SESSION_NOTICE_KEY = "eventhub_auth_notice";
const SESSION_NOTICE_TYPE_KEY = "eventhub_auth_notice_type";

// Keys whose messages should be shown without a "field: " prefix
const UNPREFIXED_KEYS = ["non_field_errors", "detail", "error"];

export class ApiError extends Error {
  constructor(message, status, fieldErrors = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

export function setAuthNotice(message, type = "error") {
  try {
    sessionStorage.setItem(SESSION_NOTICE_KEY, message);
    sessionStorage.setItem(SESSION_NOTICE_TYPE_KEY, type);
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function consumeAuthNotice() {
  try {
    const message = sessionStorage.getItem(SESSION_NOTICE_KEY);
    const type = sessionStorage.getItem(SESSION_NOTICE_TYPE_KEY) || "error";
    if (message) {
      sessionStorage.removeItem(SESSION_NOTICE_KEY);
      sessionStorage.removeItem(SESSION_NOTICE_TYPE_KEY);
      return { message, type };
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function setSessionExpiredNotice(message = SESSION_EXPIRED_MESSAGE) {
  setAuthNotice(message, "error");
}

export function consumeSessionNotice() {
  const notice = consumeAuthNotice();
  return notice ? notice.message : "";
}

// Turns DRF validation data into one readable string.
// Handles: "text", ["a", "b"], {"field": ["a"]}, {"detail": "a"}
function flattenMessages(data) {
  if (data == null) return "";
  if (typeof data === "string") return data;
  if (Array.isArray(data)) {
    return data.map(flattenMessages).filter(Boolean).join(" ");
  }
  if (typeof data === "object") {
    return Object.entries(data)
      .map(([field, value]) => {
        const text = flattenMessages(value);
        if (!text) return "";
        return UNPREFIXED_KEYS.includes(field) ? text : `${field}: ${text}`;
      })
      .filter(Boolean)
      .join(" ");
  }
  return String(data);
}

// Extracts per-field validation messages from DRF 400 error payloads.
export function extractFieldErrors(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return {};
  }
  const fields = {};
  Object.entries(data).forEach(([key, value]) => {
    if (!UNPREFIXED_KEYS.includes(key)) {
      const text = flattenMessages(value);
      if (text) fields[key] = text;
    }
  });
  return fields;
}

// Reads a failed Response and returns an ApiError with a friendly message.
export async function parseErrorResponse(response, options = {}) {
  let data = null;
  try {
    data = await response.json();
  } catch {
    // Body was empty or not JSON (e.g. a Django HTML 500 page)
  }

  const status = response.status;
  let message;
  let fieldErrors = null;

  if (status === 401) {
    message = options.unauthorizedMessage || SESSION_EXPIRED_MESSAGE;
  } else if (status === 403) {
    message = "You don't have permission to do this.";
  } else if (status === 404) {
    message =
      flattenMessages(data) || "The requested item could not be found.";
  } else if (status === 400) {
    fieldErrors = extractFieldErrors(data);
    message =
      flattenMessages(data) || "Invalid request. Please check your input.";
  } else if (status >= 500) {
    message = "Server error, please try again later.";
  } else {
    message =
      flattenMessages(data) || "Something went wrong. Please try again.";
  }

  return new ApiError(message, status, fieldErrors);
}

// Call right after fetch/apiFetch: does nothing if OK, throws ApiError if not.
export async function throwIfNotOk(response, options = {}) {
  if (!response.ok) {
    throw await parseErrorResponse(response, options);
  }
}

// Use in catch blocks to get the message to show the user.
export function getErrorMessage(err) {
  if (err instanceof ApiError) return err.message;
  // fetch() rejects with a TypeError when the server can't be reached
  if (err instanceof TypeError) return NETWORK_ERROR_MESSAGE;
  return err?.message || "Something went wrong. Please try again.";
}