import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch } from "../api";
import { throwIfNotOk, getErrorMessage, ApiError } from "../errors";

const MY_EVENTS_URL = "http://127.0.0.1:8000/events/my-events/";
const EVENT_DETAIL_BASE_URL = "http://127.0.0.1:8000/events/";

function formatDate(dateString) {
  if (!dateString) return "Date unavailable";

  return new Date(`${dateString}T00:00:00`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackType, setFeedbackType] = useState("");
  const [eventToDelete, setEventToDelete] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function fetchMyEvents() {
      try {
        const response = await apiFetch(MY_EVENTS_URL);
        await throwIfNotOk(response);

        const data = await response.json();
        if (!cancelled) {
          setEvents(data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(getErrorMessage(err));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    fetchMyEvents();

    return () => {
      cancelled = true;
    };
  }, []);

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
        localStorage.removeItem("access");
        localStorage.removeItem("refresh");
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
            className="secondary-button"
            onClick={() => navigate("/events")}
          >
            ← Back to Events
          </button>

          <button
            className="secondary-button"
            onClick={() => navigate("/my-registrations")}
          >
            My Registrations
          </button>

          <button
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
              <div className="skeleton-row header-shimmer"></div>
              <div className="skeleton-row title-shimmer"></div>
              <div className="skeleton-row desc-shimmer"></div>
              <div className="skeleton-row desc-shimmer short"></div>
              <div className="skeleton-details">
                <div className="skeleton-row meta-shimmer"></div>
                <div className="skeleton-row meta-shimmer"></div>
              </div>
              <div className="skeleton-row button-shimmer"></div>
            </article>
          ))}
        </section>
      )}

      {error && (
        <p className="events-error" role="alert">
          {error}
        </p>
      )}

      {!loading && !error && events.length === 0 && (
        <section className="events-empty">
          <h2>No events created yet</h2>
          <p>Create your first event to start welcoming attendees.</p>
          <button
            className="reset-filters-button"
            onClick={() => navigate("/create-event")}
          >
            + Create Event
          </button>
        </section>
      )}

      {!loading && !error && events.length > 0 && (
        <section className="events-grid">
          {events.map((event, index) => {
            const past = hasEventStarted(event);
            const registeredCount = event.registered_count || 0;
            const capacity = event.capacity || 1;
            const spotsLeft =
              event.spots_left !== undefined
                ? event.spots_left
                : Math.max(0, capacity - registeredCount);
            const isDeleting = deletingId === event.id;

            return (
              <article
                className={`event-card ${past ? "is-past" : ""}`}
                key={event.id}
                style={{ animationDelay: `${index * 60}ms` }}
              >
                {past && (
                  <div className="ended-ribbon-wrapper" aria-hidden="true">
                    <span className="ended-ribbon">ENDED</span>
                  </div>
                )}

                <div className="event-card-header">
                  <div className="status-badges-group">
                    <span
                      className={`event-status ${
                        past ? "past" : spotsLeft <= 0 ? "sold-out" : "upcoming"
                      }`}
                    >
                      {past ? "Started" : spotsLeft <= 0 ? "Sold Out" : "Upcoming"}
                    </span>
                  </div>

                  <span className="event-price">
                    {formatPrice(event.price)}
                  </span>
                </div>

                <h2>{event.title}</h2>

                <p className="event-description">{event.description}</p>

                <div className="event-details">
                  <p>
                    <span className="detail-icon" aria-hidden="true">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                    </span>
                    <span>
                      {formatDate(event.date)} · {formatTime(event.time)}
                    </span>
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
                </div>

                <div className="event-card-actions my-event-actions">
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
  );
}

export default MyEvents;
