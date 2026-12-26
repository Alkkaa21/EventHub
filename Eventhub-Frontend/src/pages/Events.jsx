
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE, apiFetch, clearAuthTokens } from "../api";
import { loadRazorpayScript } from "../razorpay";
import {
  throwIfNotOk,
  getErrorMessage,
  ApiError,
  setSessionExpiredNotice,
} from "../errors";

const EVENTS_URL = `${API_BASE}/events/`;
const REGISTER_URL = `${API_BASE}/events/register/`;
const CREATE_ORDER_URL = `${API_BASE}/events/payments/create-order/`;
const VERIFY_PAYMENT_URL = `${API_BASE}/events/payments/verify/`;

function isPaidEvent(event) {
  return Number(event.price) > 0;
}

// Format the event date, for example: 11 Dec 2027
function formatDate(dateString) {
  if (!dateString) return "Date unavailable";

  return new Date(`${dateString}T00:00:00`).toLocaleDateString(
    "en-IN",
    {
      day: "numeric",
      month: "short",
      year: "numeric",
    }
  );
}

// Format the event time, for example: 10:00 AM
function formatTime(timeString) {
  if (!timeString) return "Time unavailable";

  const [hours, minutes] = timeString.split(":");
  const date = new Date();
  date.setHours(Number(hours), Number(minutes), 0, 0);

  return date.toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

// Check whether the event date and time have passed.
function hasEventPassed(event) {
  if (!event.date || !event.time) return false;

  const eventDateTime = new Date(`${event.date}T${event.time}`);
  return eventDateTime.getTime() < Date.now();
}

// Compute countdown string (e.g. "Starts in 3 days", "Starts in 5 hours", "Starts today")
function getCountdownText(event) {
  if (!event.date || !event.time) return null;
  const eventDateTime = new Date(`${event.date}T${event.time}`);
  const now = Date.now();
  const diffMs = eventDateTime.getTime() - now;

  if (diffMs <= 0) return null;

  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays > 1) {
    return `Starts in ${diffDays} days`;
  } else if (diffDays === 1) {
    return "Starts tomorrow";
  } else if (diffHours > 1) {
    return `Starts in ${diffHours} hours`;
  } else if (diffHours === 1) {
    return "Starts in 1 hour";
  } else {
    return "Starts very soon";
  }
}

// Format price in Indian rupees.
function formatPrice(price) {
  const amount = Number(price);

  if (amount === 0) return "Free";

  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(amount);
}

function Events() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const resultsTopRef = useRef(null);

  const [events, setEvents] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [nextPageUrl, setNextPageUrl] = useState(null);
  const [prevPageUrl, setPrevPageUrl] = useState(null);
  const [loadedKey, setLoadedKey] = useState("");
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState("");
  const [errorStatus, setErrorStatus] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [registeringEventId, setRegisteringEventId] = useState(null);
  const [paymentStage, setPaymentStage] = useState(null);
  const [justRegisteredId, setJustRegisteredId] = useState(null);

  // URL query parameters are the source of truth for filters, sorting, and page
  const rawPageParam = searchParams.get("page");
  const parsedPage = Number(rawPageParam);
  const isValidPositivePage =
    rawPageParam === null ||
    (Number.isInteger(parsedPage) && parsedPage >= 1);
  const currentPage =
    rawPageParam === null ? 1 : isValidPositivePage ? parsedPage : 1;

  const urlSearch = searchParams.get("search") || "";
  const dateFrom = searchParams.get("date_from") || "";
  const dateTo = searchParams.get("date_to") || "";
  const freeOnly = searchParams.get("free") === "true";
  const upcomingOnly = searchParams.get("upcoming") === "true";
  const ordering = searchParams.get("ordering") === "-date" ? "-date" : "date";

  // Controlled search input synced when URL search changes externally (e.g. Back/Reset)
  const [searchInput, setSearchInput] = useState(urlSearch);
  const [prevUrlSearch, setPrevUrlSearch] = useState(urlSearch);
  if (urlSearch !== prevUrlSearch) {
    setPrevUrlSearch(urlSearch);
    setSearchInput(urlSearch);
  }

  const hasInvalidDateRange = Boolean(dateFrom && dateTo && dateFrom > dateTo);
  const validationError = hasInvalidDateRange
    ? "Start date cannot be after end date."
    : "";
  const displayError = validationError || error;
  const hasActiveFilters = Boolean(
    searchInput.trim() ||
      urlSearch ||
      dateFrom ||
      dateTo ||
      freeOnly ||
      upcomingOnly
  );

  function addToast(message, type = "success") {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }

  function removeToast(id) {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }

  function updateQueryParams(updates, { resetPage = false, replace = false } = {}) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        Object.entries(updates).forEach(([key, value]) => {
          if (
            value === "" ||
            value === false ||
            value === null ||
            value === undefined
          ) {
            next.delete(key);
          } else {
            next.set(key, String(value));
          }
        });
        if (resetPage || !next.get("page")) {
          next.set("page", "1");
        }
        return next;
      },
      { replace }
    );
  }

  function handleClearSearch() {
    setSearchInput("");
    updateQueryParams({ search: "" }, { resetPage: true });
  }

  function handleResetFilters() {
    setSearchInput("");
    setSearchParams({ page: "1" });
  }

  function handlePageChange(targetPage) {
    if (loading || targetPage < 1) return;
    updateQueryParams({ page: String(targetPage) });
    resultsTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Keep the current page in the URL even on initial /events load
  useEffect(() => {
    if (rawPageParam === null) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("page", "1");
          return next;
        },
        { replace: true }
      );
    }
  }, [rawPageParam, setSearchParams]);

  // 300 ms debounce for search input (resets page to 1 when search text changes)
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === urlSearch) return;

    const timer = setTimeout(() => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (trimmed) {
            next.set("search", trimmed);
          } else {
            next.delete("search");
          }
          next.set("page", "1");
          return next;
        },
        { replace: true }
      );
    }, 300);

    return () => clearTimeout(timer);
  }, [searchInput, urlSearch, setSearchParams]);

  // Build API URL with URLSearchParams whenever active query parameters change
  const requestUrl = (() => {
    const params = new URLSearchParams();
    if (urlSearch) params.set("search", urlSearch);
    if (dateFrom) params.set("date_from", dateFrom);
    if (dateTo) params.set("date_to", dateTo);
    if (freeOnly) params.set("free", "true");
    if (upcomingOnly) params.set("upcoming", "true");
    if (ordering) params.set("ordering", ordering);
    params.set("page", rawPageParam !== null ? rawPageParam : "1");

    return `${EVENTS_URL}?${params.toString()}`;
  })();

  const fetchKey = `${requestUrl}#${retryKey}`;
  const loading = !hasInvalidDateRange && loadedKey !== fetchKey;

  useEffect(() => {
    if (hasInvalidDateRange) return;

    const controller = new AbortController();

    async function fetchEvents() {
      try {
        const response = await apiFetch(requestUrl, {
          signal: controller.signal,
        });
        await throwIfNotOk(response);

        const data = await response.json();
        const results = Array.isArray(data) ? data : data.results || [];
        setError("");
        setErrorStatus(null);
        setEvents(results);
        setTotalCount(
          typeof data.count === "number" ? data.count : results.length
        );
        setNextPageUrl(data.next ?? null);
        setPrevPageUrl(data.previous ?? null);
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(getErrorMessage(err));
        setErrorStatus(err instanceof ApiError ? err.status : null);
      } finally {
        if (!controller.signal.aborted) {
          setLoadedKey(fetchKey);
        }
      }
    }

    fetchEvents();

    return () => controller.abort();
  }, [requestUrl, fetchKey, hasInvalidDateRange]);

  const inferredPageSize = nextPageUrl
    ? events.length || 1
    : currentPage > 1 && totalCount > events.length
    ? Math.ceil((totalCount - events.length) / (currentPage - 1))
    : Math.max(events.length, 1);
  const totalPages =
    totalCount > 0 ? Math.max(1, Math.ceil(totalCount / inferredPageSize)) : 1;
  const startItem =
    events.length > 0 ? (currentPage - 1) * inferredPageSize + 1 : 0;
  const endItem =
    events.length > 0 ? startItem + events.length - 1 : 0;

  function redirectToLoginOnUnauthorized() {
    setSessionExpiredNotice();
    clearAuthTokens();
    navigate("/");
  }

  async function verifyRazorpayPayment(event, paymentResponse) {
    setRegisteringEventId(event.id);
    setPaymentStage("verifying");

    try {
      const response = await apiFetch(VERIFY_PAYMENT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          razorpay_order_id: paymentResponse.razorpay_order_id,
          razorpay_payment_id: paymentResponse.razorpay_payment_id,
          razorpay_signature: paymentResponse.razorpay_signature,
        }),
      });

      if (response.status === 401) {
        redirectToLoginOnUnauthorized();
        return;
      }

      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }

      if (response.ok) {
        addToast(
          data?.already_verified
            ? `Payment already verified for "${event.title}".`
            : `Payment verified! You are now registered for "${event.title}"!`,
          "success"
        );
        setJustRegisteredId(event.id);
        setTimeout(() => setJustRegisteredId(null), 2500);
        setRetryKey((k) => k + 1);
        return;
      }

      if (response.status === 409 && data?.status === "authorized") {
        addToast(
          data.detail ||
            "Payment is authorized but not yet captured. Please retry shortly.",
          "error"
        );
        return;
      }

      if (response.status === 409 && data?.status === "needs_review") {
        addToast(
          data.detail ||
            "Payment was captured after the seat hold expired and recorded for manual review.",
          "error"
        );
        setRetryKey((k) => k + 1);
        return;
      }

      if (response.status === 502 || response.status === 503) {
        addToast(
          data?.detail ||
            "Could not confirm payment with Razorpay right now. Please retry.",
          "error"
        );
        return;
      }

      addToast(
        data?.detail || "Payment verification failed. Please try again.",
        "error"
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        redirectToLoginOnUnauthorized();
        return;
      }

      addToast(getErrorMessage(err), "error");
    } finally {
      setRegisteringEventId(null);
      setPaymentStage(null);
    }
  }

  async function handlePaidRegistration(event) {
    setRegisteringEventId(event.id);
    setPaymentStage("order");

    try {
      const response = await apiFetch(CREATE_ORDER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: event.id }),
      });
      await throwIfNotOk(response);

      const orderData = await response.json();

      if (!orderData.reused) {
        setEvents((prev) =>
          prev.map((e) =>
            e.id === event.id
              ? {
                  ...e,
                  active_hold_count: (e.active_hold_count || 0) + 1,
                  spots_left: Math.max(0, (e.spots_left ?? e.capacity) - 1),
                }
              : e
          )
        );
      }

      await loadRazorpayScript();

      const options = {
        key: orderData.key_id,
        amount: orderData.amount,
        currency: orderData.currency || "INR",
        name: "EventHub",
        description: event.title,
        order_id: orderData.order_id,
        theme: { color: "#1d3b31" },
        handler: (paymentResponse) => {
          verifyRazorpayPayment(event, paymentResponse);
        },
        modal: {
          ondismiss: () => {
            setRegisteringEventId(null);
            setPaymentStage(null);
            addToast(
              "Checkout closed. Your seat hold remains active briefly if you want to retry.",
              "error"
            );
          },
        },
      };

      const razorpayInstance = new window.Razorpay(options);
      razorpayInstance.on("payment.failed", (failure) => {
        const description = failure?.error?.description;
        addToast(
          description
            ? `Payment failed: ${description}`
            : "Payment failed. Please try again.",
          "error"
        );
      });
      razorpayInstance.open();
    } catch (err) {
      setRegisteringEventId(null);
      setPaymentStage(null);

      if (err instanceof ApiError && err.status === 401) {
        redirectToLoginOnUnauthorized();
        return;
      }

      addToast(getErrorMessage(err), "error");
    }
  }

  async function handleRegister(event) {
    if (isPaidEvent(event)) {
      await handlePaidRegistration(event);
      return;
    }

    setRegisteringEventId(event.id);
    setPaymentStage(null);

    try {
      const response = await apiFetch(REGISTER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: event.id }),
      });
      await throwIfNotOk(response);

      addToast(`You are now registered for "${event.title}"!`, "success");
      setJustRegisteredId(event.id);
      setTimeout(() => setJustRegisteredId(null), 2500);

      // Update spots_left and registered_count locally
      setEvents((prev) =>
        prev.map((e) =>
          e.id === event.id
            ? {
                ...e,
                registered_count: (e.registered_count || 0) + 1,
                spots_left: Math.max(0, (e.spots_left ?? e.capacity) - 1),
              }
            : e
        )
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        redirectToLoginOnUnauthorized();
        return;
      }

      addToast(getErrorMessage(err), "error");
    } finally {
      setRegisteringEventId(null);
    }
  }

  return (
    <div className="page-transition">
      <Navbar />

      {/* Toast Notification Container */}
      <div className="toast-container" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast-card ${toast.type}`}>
            <span className="toast-icon">
              {toast.type === "success" ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
              )}
            </span>
            <span className="toast-message">{toast.message}</span>
            <button
              type="button"
              className="toast-close"
              onClick={() => removeToast(toast.id)}
              aria-label="Close notification"
            >
              ×
            </button>
          </div>
        ))}
      </div>

      {/* Pine Hero Section with Integrated Search */}
      <section className="discover-hero" aria-label="Discover events">
        <div className="discover-hero-inner">
          <span className="hero-eyebrow">EVENTHUB</span>
          <h1 className="hero-title">Discover Events</h1>
          <p className="hero-subtitle">
            Curated gatherings and premier experiences across workshops, talks, and live sessions.
          </p>

          <form
            className="hero-search-form"
            onSubmit={(e) => {
              e.preventDefault();
              updateQueryParams(
                { search: searchInput.trim() },
                { resetPage: true }
              );
            }}
          >
            <div className="hero-search-input-wrap">
              <span className="search-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
              </span>
              <input
                type="search"
                className="events-search-input"
                placeholder="Search events by title or description..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label="Search events"
              />
              {searchInput && (
                <button
                  type="button"
                  className="search-clear-btn"
                  onClick={handleClearSearch}
                  aria-label="Clear search"
                >
                  ×
                </button>
              )}
            </div>

            <button type="submit" className="hero-search-btn">
              Search
            </button>
          </form>
        </div>
      </section>

      <main className="events-page events-page-body" ref={resultsTopRef}>
        {/* Clean White Filter Bar Below Hero */}
        <section className="events-toolbar" aria-label="Filter and sort events">
          <div className="filters-controls-row">
            <div className="date-filters-group">
              <div className="date-filter-field">
                <label htmlFor="date-from">From</label>
                <input
                  id="date-from"
                  type="date"
                  className="filter-date-input"
                  value={dateFrom}
                  max={dateTo || undefined}
                  onChange={(e) =>
                    updateQueryParams(
                      { date_from: e.target.value },
                      { resetPage: true }
                    )
                  }
                />
              </div>

              <div className="date-filter-field">
                <label htmlFor="date-to">To</label>
                <input
                  id="date-to"
                  type="date"
                  className="filter-date-input"
                  value={dateTo}
                  min={dateFrom || undefined}
                  onChange={(e) =>
                    updateQueryParams(
                      { date_to: e.target.value },
                      { resetPage: true }
                    )
                  }
                />
              </div>
            </div>

            <div className="filter-chips" role="group" aria-label="Event filters">
              <button
                type="button"
                className={`filter-chip ${freeOnly ? "active" : ""}`}
                aria-pressed={freeOnly}
                onClick={() =>
                  updateQueryParams(
                    { free: freeOnly ? "" : "true" },
                    { resetPage: true }
                  )
                }
              >
                Free Events
              </button>

              <button
                type="button"
                className={`filter-chip ${upcomingOnly ? "active" : ""}`}
                aria-pressed={upcomingOnly}
                onClick={() =>
                  updateQueryParams(
                    { upcoming: upcomingOnly ? "" : "true" },
                    { resetPage: true }
                  )
                }
              >
                Upcoming Only
              </button>

              {(hasActiveFilters || ordering !== "date") && (
                <button
                  type="button"
                  className="filter-chip filter-chip-reset"
                  onClick={handleResetFilters}
                >
                  Clear Filters
                </button>
              )}
            </div>

            <div className="sort-control">
              <label htmlFor="event-ordering">Sort by</label>
              <select
                id="event-ordering"
                className="sort-select"
                value={ordering}
                onChange={(e) =>
                  updateQueryParams(
                    {
                      ordering:
                        e.target.value === "date" ? "" : e.target.value,
                    },
                    { resetPage: true }
                  )
                }
              >
                <option value="date">Date: Earliest first</option>
                <option value="-date">Date: Latest first</option>
              </select>
            </div>
          </div>
        </section>

        {displayError && (
          <div className="events-error error-banner" role="alert">
            <span>
              {errorStatus === 404 && rawPageParam && rawPageParam !== "1"
                ? "That page does not exist or has no events."
                : displayError}
            </span>
            {!validationError && (
              <div className="error-banner-actions">
                {errorStatus === 404 && rawPageParam && rawPageParam !== "1" ? (
                  <button
                    type="button"
                    className="secondary-button error-action-btn"
                    onClick={() => updateQueryParams({ page: "1" })}
                  >
                    Go to Page 1
                  </button>
                ) : (
                  <button
                    type="button"
                    className="secondary-button error-action-btn"
                    onClick={() => setRetryKey((k) => k + 1)}
                  >
                    Try Again
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Skeleton Loading State */}
        {loading && (
          <section className="events-grid">
            {[1, 2, 3].map((n) => (
              <article className="event-card skeleton-card" key={n}>
                <div className="skeleton-cover"></div>
                <div className="skeleton-body">
                  <div className="skeleton-row header-shimmer"></div>
                  <div className="skeleton-row title-shimmer"></div>
                  <div className="skeleton-row desc-shimmer"></div>
                  <div className="skeleton-row desc-shimmer short"></div>
                  <div className="skeleton-details">
                    <div className="skeleton-row meta-shimmer"></div>
                    <div className="skeleton-row meta-shimmer"></div>
                  </div>
                  <div className="skeleton-row button-shimmer"></div>
                </div>
              </article>
            ))}
          </section>
        )}

        {/* Empty State When No Events Match */}
        {!loading && !displayError && events.length === 0 && (
          <section className="events-empty">
            <div className="empty-icon-wrap" aria-hidden="true">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="8" y1="12" x2="16" y2="12"></line></svg>
            </div>
            <h2>
              {hasActiveFilters ? "No matching events found" : "No events available"}
            </h2>
            <p>
              {hasActiveFilters
                ? "Try adjusting your search terms, date range, or clearing active filters."
                : "Check back later for newly announced experiences."}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                className="reset-filters-button"
                onClick={handleResetFilters}
              >
                Reset Filters
              </button>
            )}
          </section>
        )}

        {/* Events Grid */}
        {!loading && !displayError && events.length > 0 && (
          <section className="events-grid">
            {events.map((event) => {
              const past = hasEventPassed(event);
              const isRegistering = registeringEventId === event.id;
              const isCelebrated = justRegisteredId === event.id;
              const capacity = event.capacity || 1;
              const registeredCount = event.registered_count || 0;
              const activeHoldCount = event.active_hold_count || 0;
              const isPaid = isPaidEvent(event);
              const spotsLeft =
                event.spots_left !== undefined
                  ? event.spots_left
                  : Math.max(0, capacity - registeredCount - activeHoldCount);
              const isSoldOut = spotsLeft <= 0;
              const fillRatio = Math.min(
                1,
                (registeredCount + activeHoldCount) / capacity
              );
              const isAlmostFull = !past && !isSoldOut && spotsLeft / capacity <= 0.2;
              const countdownText = !past ? getCountdownText(event) : null;
              const coverImage = event.image || event.cover_image;
              const coverInitial = (event.title?.trim().charAt(0) || "E").toUpperCase();

              return (
                <article
                  className={`event-card ${past ? "is-past" : ""} ${isCelebrated ? "celebrating" : ""}`}
                  key={event.id}
                >
                  {/* Cover Image / Pine Fallback + Overlaid Date & Status Badges */}
                  <div className="event-card-cover">
                    {coverImage ? (
                      <img
                        src={coverImage}
                        alt={event.title}
                        className="event-card-cover-img"
                      />
                    ) : (
                      <div className="event-card-cover-fallback" aria-hidden="true">
                        <svg className="event-cover-pattern" width="100%" height="100%">
                          <defs>
                            <pattern
                              id={`cover-dots-${event.id}`}
                              width="20"
                              height="20"
                              patternUnits="userSpaceOnUse"
                            >
                              <circle cx="2" cy="2" r="1.4" fill="currentColor" />
                            </pattern>
                          </defs>
                          <rect width="100%" height="100%" fill={`url(#cover-dots-${event.id})`} />
                        </svg>
                        <span className="event-cover-initial">{coverInitial}</span>
                      </div>
                    )}

                    <span className="event-card-date-badge">
                      {formatDate(event.date)}
                    </span>

                    <span
                      className={`event-status event-card-status-corner ${
                        past ? "past" : isSoldOut ? "sold-out" : "upcoming"
                      }`}
                    >
                      {past ? "Ended" : isSoldOut ? "Sold Out" : "Upcoming"}
                    </span>
                  </div>

                  {/* Card Body */}
                  <div className="event-card-body">
                    {(isAlmostFull || countdownText) && (
                      <div className="status-badges-group">
                        {isAlmostFull && (
                          <span className="badge-almost-full">
                            Almost Full
                          </span>
                        )}
                        {countdownText && (
                          <div className="countdown-pill" aria-label={countdownText}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                            <span>{countdownText}</span>
                          </div>
                        )}
                      </div>
                    )}

                    <h2>{event.title}</h2>

                    <p className="event-description">
                      {event.description}
                    </p>

                    <div className="event-details">
                      <p>
                        <span className="detail-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                        </span>
                        <span>{formatTime(event.time)}</span>
                      </p>

                      <p>
                        <span className="detail-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
                        </span>
                        <span>{event.venue}</span>
                      </p>

                      <p>
                        <span className="detail-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
                        </span>
                        <span>
                          {registeredCount} / {capacity} registered
                          {activeHoldCount > 0 ? ` · ${activeHoldCount} held` : ""} ·{" "}
                          {isSoldOut ? "Sold Out" : `${spotsLeft} spots left`}
                        </span>
                      </p>

                      {/* Capacity Progress Bar */}
                      <div className="capacity-bar-container" title={`${Math.round(fillRatio * 100)}% capacity filled`}>
                        <div
                          className={`capacity-bar-fill ${isAlmostFull ? "is-critical" : isSoldOut ? "is-full" : ""}`}
                          style={{ width: `${Math.round(fillRatio * 100)}%` }}
                        />
                      </div>
                    </div>

                    {/* Clean Footer Row: Price Left, Actions Right */}
                    <div className="event-card-footer">
                      <div className="event-price-block">
                        <span className="event-price-label">Ticket</span>
                        <span className="event-price">
                          {formatPrice(event.price)}
                        </span>
                      </div>

                      <div className="event-card-actions">
                        {event.is_owner && (
                          <button
                            type="button"
                            className="edit-event-btn"
                            onClick={() => navigate(`/edit-event/${event.id}`, { state: { event } })}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                            </svg>
                            Edit
                          </button>
                        )}

                        <button
                          type="button"
                          className={`register-button ${isCelebrated ? "is-success-btn" : ""}`}
                          onClick={() => handleRegister(event)}
                          disabled={past || isSoldOut || isRegistering}
                        >
                          {isRegistering ? (
                            <span className="btn-loading-content">
                              <span className="btn-spinner" aria-hidden="true"></span>
                              {paymentStage === "order"
                                ? "Starting Payment..."
                                : paymentStage === "verifying"
                                ? "Verifying..."
                                : "Registering..."}
                            </span>
                          ) : isCelebrated ? (
                            <span className="btn-success-content">
                              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                              Registered!
                            </span>
                          ) : past ? (
                            "Ended"
                          ) : isSoldOut ? (
                            "Sold Out"
                          ) : isPaid ? (
                            "Pay & Register"
                          ) : (
                            "Register"
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        )}

        {/* Pagination Controls */}
        {!loading && !displayError && events.length > 0 && (
          <nav className="pagination-bar" aria-label="Events pagination">
            <button
              type="button"
              className="secondary-button pagination-btn"
              onClick={() => handlePageChange(currentPage - 1)}
              disabled={loading || !prevPageUrl}
            >
              ← Previous
            </button>

            <div className="pagination-info">
              <span className="pagination-page-label">
                Page {currentPage} of {totalPages}
              </span>
              <span className="pagination-count-label">
                Showing {startItem}–{endItem} of {totalCount}{" "}
                {totalCount === 1 ? "event" : "events"}
              </span>
            </div>

            <button
              type="button"
              className="secondary-button pagination-btn"
              onClick={() => handlePageChange(currentPage + 1)}
              disabled={loading || !nextPageUrl}
            >
              Next →
            </button>
          </nav>
        )}
      </main>
    </div>
  );
}

export default Events;

