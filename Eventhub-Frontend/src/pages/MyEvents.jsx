import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE, apiFetch, clearAuthTokens } from "../api";
import {
  ApiError,
  getErrorMessage,
  setSessionExpiredNotice,
  throwIfNotOk,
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
        { method: "DELETE" }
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
        navigate("/login");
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

      <main className="eh-main">
        <div className="eh-container">
          <header className="eh-page-header">
            <div>
              <p className="eh-eyebrow">Organizer Workspace</p>
              <h1 className="eh-page-title">Events I Organize</h1>
              <p className="eh-page-subtitle">
                Manage your published events, monitor registrations, and launch
                door check-in.
              </p>
            </div>

            <div className="eh-card-actions">
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => navigate("/dashboard")}
              >
                Registration Overview
              </button>
              <button
                type="button"
                className="eh-btn eh-btn-primary eh-btn-sm"
                onClick={() => navigate("/create-event")}
              >
                Create Event
              </button>
            </div>
          </header>

          {feedbackMessage && (
            <div
              className={`eh-alert ${
                feedbackType === "error" ? "is-error" : "is-success"
              }`}
              role={feedbackType === "error" ? "alert" : "status"}
            >
              <span>{feedbackMessage}</span>
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => setFeedbackMessage("")}
              >
                Dismiss
              </button>
            </div>
          )}

          {loading && (
            <div className="eh-empty-state" aria-busy="true">
              <p>Loading your events...</p>
            </div>
          )}

          {!loading && error && (
            <div className="eh-alert is-error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => setRetryKey((k) => k + 1)}
              >
                Try Again
              </button>
            </div>
          )}

          {!loading && !error && events.length === 0 && (
            <section className="eh-empty-state">
              <h2>No events created yet</h2>
              <p>
                Publish your first event to start accepting registrations and
                issuing QR tickets.
              </p>
              <button
                type="button"
                className="eh-btn eh-btn-primary"
                onClick={() => navigate("/create-event")}
              >
                Create Event
              </button>
            </section>
          )}

          {!loading && !error && events.length > 0 && (
            <div className="eh-bookings-grid">
              {events.map((event) => {
                const started = hasEventStarted(event);
                const capacity = event.capacity || 1;
                const registeredCount = event.registered_count || 0;
                const spotsLeft =
                  event.spots_left !== undefined
                    ? event.spots_left
                    : Math.max(0, capacity - registeredCount);
                const isDeleting = deletingId === event.id;

                return (
                  <article key={event.id} className="eh-ticket-card">
                    <div className="eh-ticket-header">
                      <div>
                        <p className="eh-card-date">
                          {formatDate(event.date)} · {formatTime(event.time)}
                        </p>
                        <h2 className="eh-card-title">{event.title}</h2>
                        <p className="eh-card-venue">{event.venue}</p>
                      </div>

                      <span
                        className={`eh-status-tag ${
                          started ? "is-checked" : "is-valid"
                        }`}
                      >
                        {started ? "Started" : "Upcoming"}
                      </span>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "18px",
                        fontSize: "0.92rem",
                      }}
                    >
                      <span>
                        <strong>{registeredCount}</strong> / {capacity}{" "}
                        registered
                      </span>
                      <span>
                        <strong>{spotsLeft}</strong> spots left
                      </span>
                      <span>
                        <strong>{formatPrice(event.price)}</strong>
                      </span>
                    </div>

                    <div className="eh-ticket-actions">
                      <button
                        type="button"
                        className="eh-btn eh-btn-primary eh-btn-sm"
                        disabled={isDeleting}
                        onClick={() => navigate(`/check-in/${event.id}`)}
                      >
                        Scan Tickets
                      </button>

                      <button
                        type="button"
                        className="eh-btn eh-btn-secondary eh-btn-sm"
                        disabled={isDeleting}
                        onClick={() =>
                          navigate(`/edit-event/${event.id}`, {
                            state: { event },
                          })
                        }
                      >
                        Edit
                      </button>

                      <button
                        type="button"
                        className="eh-btn eh-btn-danger eh-btn-sm"
                        disabled={isDeleting}
                        onClick={() => openDeleteDialog(event)}
                      >
                        {isDeleting ? "Deleting..." : "Delete"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      {eventToDelete && (
        <div
          className="eh-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="eh-delete-event-title"
          onClick={closeDeleteDialog}
        >
          <div className="eh-modal" onClick={(e) => e.stopPropagation()}>
            <p className="eh-eyebrow">Delete Event</p>
            <h2
              id="eh-delete-event-title"
              className="eh-page-title"
              style={{ fontSize: "1.8rem", marginBottom: "10px" }}
            >
              {eventToDelete.title}
            </h2>
            <p style={{ margin: "0 0 18px", color: "var(--color-muted)" }}>
              Are you sure you want to delete this event? Events with active
              registrations or past start times cannot be deleted.
            </p>
            <div className="eh-card-actions">
              <button
                type="button"
                className="eh-btn eh-btn-secondary"
                disabled={deletingId !== null}
                onClick={closeDeleteDialog}
              >
                Cancel
              </button>
              <button
                type="button"
                className="eh-btn eh-btn-danger"
                disabled={deletingId !== null}
                onClick={confirmDeleteEvent}
              >
                {deletingId !== null ? "Deleting..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default MyEvents;
