import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE, apiFetch, clearAuthTokens } from "../api";
import {
  throwIfNotOk,
  getErrorMessage,
  ApiError,
  setSessionExpiredNotice,
} from "../errors";

const MY_EVENTS_URL = `${API_BASE}/events/my-events/`;
const EVENT_DETAIL_BASE_URL = `${API_BASE}/events/`;

function formatDate(dateString) {
  if (!dateString) return "Date unavailable";

  return new Date(`${dateString}T00:00:00`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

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

function formatPrice(price) {
  const amount = Number(price);
  if (amount === 0) return "Free";

  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(amount);
}

function hasEventStarted(event) {
  if (!event.date || !event.time) return false;
  const eventDateTime = new Date(`${event.date}T${event.time}`);
  return eventDateTime.getTime() <= Date.now();
}

function MyEvents() {
  const navigate = useNavigate();

  const [events, setEvents] = useState([]);
  const [loadedKey, setLoadedKey] = useState(-1);
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState("");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackType, setFeedbackType] = useState("");
  const [eventToDelete, setEventToDelete] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const loading = loadedKey !== retryKey;

  useEffect(() => {
    const controller = new AbortController();

    async function fetchMyEvents() {
      try {
        const response = await apiFetch(MY_EVENTS_URL, {
          signal: controller.signal,
        });
        await throwIfNotOk(response);

        const data = await response.json();
        setError("");
        setEvents(Array.isArray(data) ? data : data.results || []);
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(getErrorMessage(err));
      } finally {
        if (!controller.signal.aborted) {
          setLoadedKey(retryKey);
        }
      }
    }

    fetchMyEvents();

    return () => controller.abort();
  }, [retryKey]);

  function openDeleteDialog(event) {
    setFeedbackMessage("");
    setFeedbackType("");
    setEventToDelete(event);
  }

  function closeDeleteDialog() {
    if (deletingId !== null) return;
    setEventToDelete(null);
  }

  async function confirmDeleteEvent() {
    if (!eventToDelete) return;

    const targetEvent = eventToDelete;
    setDeletingId(targetEvent.id);
    setFeedbackMessage("");
    setFeedbackType("");

    try {
      const response = await apiFetch(
        `${EVENT_DETAIL_BASE_URL}${targetEvent.id}/`,
        {
          method: "DELETE",
        }
      );
      await throwIfNotOk(response);

      setEvents((prev) => prev.filter((ev) => ev.id !== targetEvent.id));
      setEventToDelete(null);
      setFeedbackMessage(`"${targetEvent.title}" has been deleted.`);
      setFeedbackType("success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSessionExpiredNotice();
        clearAuthTokens();
        navigate("/");
        return;
      }

      setEventToDelete(null);
      setFeedbackMessage(getErrorMessage(err));
      setFeedbackType("error");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="page-transition">
      <Navbar />

      <main className="events-page">
        <header className="events-header">
          <div>
            <p className="eyebrow">EVENTHUB</p>
            <h1>My Events</h1>
            <p className="events-subtitle">
              Manage the events you have created and keep track of attendance.
            </p>
          </div>

          <div className="events-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => navigate("/events")}
            >
              ← Back to Events
            </button>

            <button
              type="button"
              className="header-cta-button"
              onClick={() => navigate("/create-event")}
            >
              + Create Event
            </button>
          </div>
        </header>

        {feedbackMessage && (
          <div
            className={`registration-notice my-events-notice ${feedbackType}`}
            role={feedbackType === "error" ? "alert" : "status"}
          >
            <span>{feedbackMessage}</span>
            <button
              type="button"
              className="notice-dismiss-btn"
              onClick={() => setFeedbackMessage("")}
              aria-label="Dismiss message"
            >
              ×
            </button>
          </div>
        )}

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

        {!loading && error && (
          <div className="events-error error-banner" role="alert">
            <span>{error}</span>
            <div className="error-banner-actions">
              <button
                type="button"
                className="secondary-button error-action-btn"
                onClick={() => setRetryKey((k) => k + 1)}
              >
                Try Again
              </button>
            </div>
          </div>
        )}

        {!loading && !error && events.length === 0 && (
          <section className="events-empty">
            <div className="empty-icon-wrap" aria-hidden="true">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
            </div>
            <h2>No events created yet</h2>
            <p>Create your first event to start welcoming attendees.</p>
            <button
              type="button"
              className="reset-filters-button"
              onClick={() => navigate("/create-event")}
            >
              + Create Event
            </button>
          </section>
        )}

        {!loading && !error && events.length > 0 && (
          <section className="events-grid">
            {events.map((event) => {
              const past = hasEventStarted(event);
              const registeredCount = event.registered_count || 0;
              const capacity = event.capacity || 1;
              const spotsLeft =
                event.spots_left !== undefined
                  ? event.spots_left
                  : Math.max(0, capacity - registeredCount);
              const fillRatio = Math.min(1, registeredCount / capacity);
              const isDeleting = deletingId === event.id;
              const coverImage = event.image || event.cover_image;
              const coverInitial = (event.title?.trim().charAt(0) || "E").toUpperCase();

              return (
                <article
                  className={`event-card ${past ? "is-past" : ""}`}
                  key={event.id}
                >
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
                              id={`my-cover-dots-${event.id}`}
                              width="20"
                              height="20"
                              patternUnits="userSpaceOnUse"
                            >
                              <circle cx="2" cy="2" r="1.4" fill="currentColor" />
                            </pattern>
                          </defs>
                          <rect width="100%" height="100%" fill={`url(#my-cover-dots-${event.id})`} />
                        </svg>
                        <span className="event-cover-initial">{coverInitial}</span>
                      </div>
                    )}

                    <span className="event-card-date-badge">
                      {formatDate(event.date)}
                    </span>

                    <span
                      className={`event-status event-card-status-corner ${
                        past ? "past" : spotsLeft <= 0 ? "sold-out" : "upcoming"
                      }`}
                    >
                      {past ? "Ended" : spotsLeft <= 0 ? "Sold Out" : "Upcoming"}
                    </span>
                  </div>

                  <div className="event-card-body">
                    <h2>{event.title}</h2>

                    <p className="event-description">{event.description}</p>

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
                          {registeredCount} registered / {capacity} total
                        </span>
                      </p>

                      <div className="capacity-bar-container" title={`${Math.round(fillRatio * 100)}% capacity filled`}>
                        <div
                          className={`capacity-bar-fill ${spotsLeft <= 0 ? "is-full" : ""}`}
                          style={{ width: `${Math.round(fillRatio * 100)}%` }}
                        />
                      </div>
                    </div>

                    <div className="event-card-footer">
                      <div className="event-price-block">
                        <span className="event-price-label">Ticket</span>
                        <span className="event-price">
                          {formatPrice(event.price)}
                        </span>
                      </div>

                      <div className="event-card-actions">
                        <button
                          type="button"
                          className="edit-event-btn"
                          onClick={() => navigate(`/check-in/${event.id}`)}
                          disabled={isDeleting}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="7" height="7" />
                            <rect x="14" y="3" width="7" height="7" />
                            <rect x="3" y="14" width="7" height="7" />
                            <path d="M14 14h3v3h-3zM18 18h3v3h-3z" />
                          </svg>
                          Scan
                        </button>

                        <button
                          type="button"
                          className="edit-event-btn"
                          onClick={() =>
                            navigate(`/edit-event/${event.id}`, { state: { event } })
                          }
                          disabled={isDeleting}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                          </svg>
                          Edit
                        </button>

                        <button
                          type="button"
                          className="delete-event-btn"
                          onClick={() => openDeleteDialog(event)}
                          disabled={isDeleting}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                          </svg>
                          {isDeleting ? "Deleting..." : "Delete"}
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        )}

        {eventToDelete && (
          <div
            className="confirm-modal-backdrop"
            role="presentation"
            onClick={closeDeleteDialog}
          >
            <div
              className="confirm-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-dialog-title"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="eyebrow">CONFIRM DELETION</p>
              <h2 id="delete-dialog-title">Delete Event?</h2>
              <p className="confirm-modal-text">
                Are you sure you want to delete{" "}
                <strong>&ldquo;{eventToDelete.title}&rdquo;</strong>? This action
                cannot be undone.
              </p>

              {(eventToDelete.registered_count || 0) > 0 && (
                <p className="confirm-modal-warning">
                  Note: This event currently has {eventToDelete.registered_count}{" "}
                  registered participant
                  {eventToDelete.registered_count === 1 ? "" : "s"}.
                </p>
              )}

              <div className="confirm-modal-actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={closeDeleteDialog}
                  disabled={deletingId !== null}
                >
                  Cancel
                </button>

                <button
                  type="button"
                  className="confirm-delete-btn"
                  onClick={confirmDeleteEvent}
                  disabled={deletingId !== null}
                >
                  {deletingId !== null ? "Deleting..." : "Yes, Delete Event"}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default MyEvents;
