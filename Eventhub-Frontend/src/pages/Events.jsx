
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

// Format the event date for lineup display, e.g. { dayMonth: "11 DEC", year: "2027" }
function formatLineupDate(dateString) {
  if (!dateString) return { dayMonth: "TBA", year: "" };

  const parsed = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return { dayMonth: dateString, year: "" };
  }

  const day = parsed.toLocaleDateString("en-IN", { day: "2-digit" });
  const month = parsed
    .toLocaleDateString("en-IN", { month: "short" })
    .toUpperCase();
  return { dayMonth: `${day} ${month}`, year: String(parsed.getFullYear()) };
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
  const [brokenImages, setBrokenImages] = useState({});
  const [selectedEvent, setSelectedEvent] = useState(null);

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
    navigate("/login");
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
        setSessionExpiredNotice();
        clearAuthTokens();
        navigate("/login");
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

      <div className="eh-toast-container" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`eh-toast ${toast.type}`}>
            <span>{toast.message}</span>
            <button
              type="button"
              className="eh-toast-close"
              onClick={() => removeToast(toast.id)}
              aria-label="Close notification"
            >
              ×
            </button>
          </div>
        ))}
      </div>

      <main className="eh-main" ref={resultsTopRef}>
        <div className="eh-container">
          <header className="eh-page-header">
            <div>
              <p className="eh-eyebrow">Explore</p>
              <h1 className="eh-page-title">Discover Events</h1>
              <p className="eh-page-subtitle">
                Browse upcoming sessions, filter by date or price, and claim
                your QR ticket.
              </p>
            </div>
          </header>

          <section className="eh-toolbar" aria-label="Search and filter events">
            <form
              className="eh-search-row"
              onSubmit={(e) => {
                e.preventDefault();
                updateQueryParams(
                  { search: searchInput.trim() },
                  { resetPage: true }
                );
              }}
            >
              <div className="eh-search-input-wrap">
                <input
                  type="search"
                  className="eh-input"
                  placeholder="Search events by title or description..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  aria-label="Search events"
                />
                {searchInput && (
                  <button
                    type="button"
                    className="eh-search-clear"
                    onClick={handleClearSearch}
                    aria-label="Clear search"
                  >
                    ×
                  </button>
                )}
              </div>

              <button type="submit" className="eh-btn eh-btn-primary">
                Search
              </button>
            </form>

            <div className="eh-filters-row">
              <div className="eh-date-pair">
                <div className="eh-field">
                  <label htmlFor="date-from">From</label>
                  <input
                    id="date-from"
                    type="date"
                    className="eh-input"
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

                <div className="eh-field">
                  <label htmlFor="date-to">To</label>
                  <input
                    id="date-to"
                    type="date"
                    className="eh-input"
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

              <div
                className="eh-filter-chips"
                role="group"
                aria-label="Event filters"
              >
                <button
                  type="button"
                  className={`eh-chip ${freeOnly ? "is-active" : ""}`}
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
                  className={`eh-chip ${upcomingOnly ? "is-active" : ""}`}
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
                    className="eh-chip"
                    onClick={handleResetFilters}
                  >
                    Clear Filters
                  </button>
                )}
              </div>

              <div className="eh-field">
                <label htmlFor="event-ordering">Sort by</label>
                <select
                  id="event-ordering"
                  className="eh-select"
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
            <div className="eh-alert is-error" role="alert">
              <span>
                {errorStatus === 404 && rawPageParam && rawPageParam !== "1"
                  ? "That page does not exist or has no events."
                  : displayError}
              </span>
              {!validationError && (
                <div>
                  {errorStatus === 404 && rawPageParam && rawPageParam !== "1" ? (
                    <button
                      type="button"
                      className="eh-btn eh-btn-secondary eh-btn-sm"
                      onClick={() => updateQueryParams({ page: "1" })}
                    >
                      Go to Page 1
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="eh-btn eh-btn-secondary eh-btn-sm"
                      onClick={() => setRetryKey((k) => k + 1)}
                    >
                      Try Again
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {loading && (
            <div className="eh-empty-state" aria-busy="true">
              <p>Loading events...</p>
            </div>
          )}

          {!loading && !displayError && events.length === 0 && (
            <div className="eh-empty-state">
              <h2>
                {hasActiveFilters
                  ? "No matching events found"
                  : "No events available"}
              </h2>
              <p>
                {hasActiveFilters
                  ? "Try adjusting your search terms, date range, or clearing active filters."
                  : "Check back later for newly announced events."}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="eh-btn eh-btn-primary"
                  onClick={handleResetFilters}
                >
                  Reset Filters
                </button>
              )}
            </div>
          )}

          {!loading && !displayError && events.length > 0 && (
            <div className="eh-cards-grid">
              {events.map((event) => {
                const past = hasEventPassed(event);
                const isRegistering = registeringEventId === event.id;
                const isCelebrated = justRegisteredId === event.id;
                const capacity = event.capacity || 1;
                const registeredCount = event.registered_count || 0;
                const spotsLeft =
                  event.spots_left !== undefined
                    ? event.spots_left
                    : Math.max(0, capacity - registeredCount);
                const isSoldOut = spotsLeft <= 0;
                const { dayMonth, year } = formatLineupDate(event.date);
                const timeText = formatTime(event.time);
                const imageSrc =
                  event.image_url || event.image || event.cover_image;
                const showImage = Boolean(imageSrc) && !brokenImages[event.id];

                return (
                  <article
                    key={event.id}
                    className={`eh-event-card ${past ? "is-past" : ""}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedEvent(event)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedEvent(event);
                      }
                    }}
                  >
                    <div className="eh-card-media">
                      {showImage ? (
                        <img
                          src={imageSrc}
                          alt={event.title}
                          className="eh-card-img"
                          onError={() =>
                            setBrokenImages((prev) => ({
                              ...prev,
                              [event.id]: true,
                            }))
                          }
                        />
                      ) : (
                        <div className="eh-card-fallback" aria-hidden="true">
                          <span className="eh-card-fallback-date">
                            {dayMonth}
                          </span>
                          {year && (
                            <span className="eh-card-fallback-year">
                              {year}
                            </span>
                          )}
                        </div>
                      )}

                      {showImage && (
                        <span className="eh-card-date-stamp">{dayMonth}</span>
                      )}

                      {past && <span className="eh-card-badge">Ended</span>}
                    </div>

                    <div className="eh-card-body">
                      <p className="eh-card-date">
                        {[dayMonth, year, timeText].filter(Boolean).join(" · ")}
                      </p>
                      <h2 className="eh-card-title">{event.title}</h2>
                      <p className="eh-card-venue">{event.venue}</p>

                      <div
                        className="eh-card-footer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="eh-card-price-block">
                          <strong>{formatPrice(event.price)}</strong>
                          <span>
                            {past
                              ? "Ended"
                              : isSoldOut
                                ? "Sold Out"
                                : `${spotsLeft} spots left`}
                          </span>
                        </div>

                        <div className="eh-card-actions">
                          {event.is_owner && (
                            <button
                              type="button"
                              className="eh-btn eh-btn-secondary eh-btn-sm"
                              onClick={() =>
                                navigate(`/edit-event/${event.id}`, {
                                  state: { event },
                                })
                              }
                            >
                              Edit
                            </button>
                          )}

                          <button
                            type="button"
                            className="eh-btn eh-btn-primary eh-btn-sm"
                            onClick={() => handleRegister(event)}
                            disabled={past || isSoldOut || isRegistering}
                          >
                            {isRegistering
                              ? paymentStage === "order"
                                ? "Starting payment..."
                                : paymentStage === "verifying"
                                  ? "Verifying..."
                                  : "Registering..."
                              : isCelebrated
                                ? "Registered"
                                : past
                                  ? "Ended"
                                  : isSoldOut
                                    ? "Sold Out"
                                    : isPaidEvent(event) ? "Pay & Register" : "Register"}
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {!loading && !displayError && events.length > 0 && (
            <nav className="eh-pagination" aria-label="Events pagination">
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => handlePageChange(currentPage - 1)}
                disabled={loading || !prevPageUrl}
              >
                ← Previous
              </button>

              <span>
                Page {currentPage} of {totalPages} · Showing {startItem}–
                {endItem} of {totalCount}{" "}
                {totalCount === 1 ? "event" : "events"}
              </span>

              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => handlePageChange(currentPage + 1)}
                disabled={loading || !nextPageUrl}
              >
                Next →
              </button>
            </nav>
          )}
        </div>
      </main>

      {selectedEvent &&
        (() => {
          const ev = selectedEvent;
          const past = hasEventPassed(ev);
          const isRegistering = registeringEventId === ev.id;
          const isCelebrated = justRegisteredId === ev.id;
          const capacity = ev.capacity || 1;
          const registeredCount = ev.registered_count || 0;
          const spotsLeft =
            ev.spots_left !== undefined
              ? ev.spots_left
              : Math.max(0, capacity - registeredCount);
          const isSoldOut = spotsLeft <= 0;
          const { dayMonth, year } = formatLineupDate(ev.date);
          const timeText = formatTime(ev.time);
          const imageSrc = ev.image_url || ev.image || ev.cover_image;
          const showImage = Boolean(imageSrc) && !brokenImages[ev.id];

          return (
            <div
              className="eh-modal-backdrop"
              role="dialog"
              aria-modal="true"
              aria-labelledby="eh-event-modal-title"
              onClick={() => setSelectedEvent(null)}
            >
              <div className="eh-modal" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="eh-modal-close"
                  onClick={() => setSelectedEvent(null)}
                  aria-label="Close event details"
                >
                  ×
                </button>

                <div
                  className="eh-card-media"
                  style={{ marginBottom: "18px", borderRadius: "4px" }}
                >
                  {showImage ? (
                    <img
                      src={imageSrc}
                      alt={ev.title}
                      className="eh-card-img"
                      onError={() =>
                        setBrokenImages((prev) => ({
                          ...prev,
                          [ev.id]: true,
                        }))
                      }
                    />
                  ) : (
                    <div className="eh-card-fallback" aria-hidden="true">
                      <span className="eh-card-fallback-date">{dayMonth}</span>
                      {year && (
                        <span className="eh-card-fallback-year">{year}</span>
                      )}
                    </div>
                  )}
                  {past && <span className="eh-card-badge">Ended</span>}
                </div>

                <p className="eh-card-date">
                  {[dayMonth, year, timeText].filter(Boolean).join(" · ")} ·{" "}
                  {ev.venue}
                </p>
                <h2
                  id="eh-event-modal-title"
                  className="eh-page-title"
                  style={{ fontSize: "2rem", margin: "6px 0 12px" }}
                >
                  {ev.title}
                </h2>
                <p style={{ margin: "0 0 16px", whiteSpace: "pre-line" }}>
                  {ev.description}
                </p>
                <p style={{ margin: "0 0 20px", fontWeight: 600 }}>
                  {formatPrice(ev.price)} ·{" "}
                  {past
                    ? "Ended"
                    : isSoldOut
                      ? "Sold Out"
                      : `${spotsLeft} of ${capacity} spots left`}
                </p>

                <div className="eh-card-actions">
                  {ev.is_owner && (
                    <button
                      type="button"
                      className="eh-btn eh-btn-secondary"
                      onClick={() => {
                        setSelectedEvent(null);
                        navigate(`/edit-event/${ev.id}`, {
                          state: { event: ev },
                        });
                      }}
                    >
                      Edit Event
                    </button>
                  )}

                  <button
                    type="button"
                    className="eh-btn eh-btn-primary"
                    onClick={() => handleRegister(ev)}
                    disabled={past || isSoldOut || isRegistering}
                  >
                    {isRegistering
                      ? paymentStage === "order"
                                ? "Starting payment..."
                                : paymentStage === "verifying"
                                  ? "Verifying..."
                                  : "Registering..."
                      : isCelebrated
                        ? "Registered"
                        : past
                          ? "Ended"
                          : isSoldOut
                            ? "Sold Out"
                            : isPaidEvent(ev) ? "Pay & Register" : "Register"}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
}

export default Events;

