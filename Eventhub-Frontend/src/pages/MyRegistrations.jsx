import { API_BASE, apiFetch, clearAuthTokens } from "../api";
import {
  throwIfNotOk,
  getErrorMessage,
  ApiError,
  setSessionExpiredNotice,
} from "../errors";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";

const MY_REGISTRATIONS_URL = `${API_BASE}/events/my-registrations/`;
const CANCEL_REGISTRATION_BASE_URL = `${API_BASE}/events/registrations/`;

function formatDate(dateString) {
  if (!dateString) return "Date unavailable";

  return new Date(`${dateString}T00:00:00`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatDateTime(dateString) {
  if (!dateString) return "Time unavailable";

  return new Date(dateString).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function hasEventStarted(date, time) {
  if (!date) return false;
  const timeString = time || "00:00:00";
  const eventDateTime = new Date(`${date}T${timeString}`);
  return eventDateTime.getTime() <= Date.now();
}

function MyRegistrations() {
  const navigate = useNavigate();

  const [registrations, setRegistrations] = useState([]);
  const [loadedKey, setLoadedKey] = useState(-1);
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState("");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackType, setFeedbackType] = useState("");
  const [registrationToCancel, setRegistrationToCancel] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);

  const loading = loadedKey !== retryKey;

  useEffect(() => {
    const controller = new AbortController();

    async function fetchRegistrations() {
      try {
        const response = await apiFetch(MY_REGISTRATIONS_URL, {
          signal: controller.signal,
        });
        await throwIfNotOk(response);

        const data = await response.json();
        setError("");
        setRegistrations(Array.isArray(data) ? data : data.results || []);
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(getErrorMessage(err));
      } finally {
        if (!controller.signal.aborted) {
          setLoadedKey(retryKey);
        }
      }
    }

    fetchRegistrations();

    return () => controller.abort();
  }, [retryKey]);

  function openCancelDialog(registration) {
    setFeedbackMessage("");
    setFeedbackType("");
    setRegistrationToCancel(registration);
  }

  function closeCancelDialog() {
    if (cancellingId !== null) return;
    setRegistrationToCancel(null);
  }

  async function confirmCancelRegistration() {
    if (!registrationToCancel) return;

    const targetRegistration = registrationToCancel;
    setFeedbackMessage("");
    setFeedbackType("");
    setCancellingId(targetRegistration.id);

    try {
      const response = await apiFetch(
        `${CANCEL_REGISTRATION_BASE_URL}${targetRegistration.id}/`,
        {
          method: "DELETE",
        }
      );
      await throwIfNotOk(response);

      // Remove the cancelled registration from the displayed state after success
      setRegistrations((prev) =>
        prev.filter((r) => r.id !== targetRegistration.id)
      );
      setRegistrationToCancel(null);
      setFeedbackMessage(
        `Your registration for "${targetRegistration.event_title}" has been cancelled.`
      );
      setFeedbackType("success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSessionExpiredNotice();
        clearAuthTokens();
        navigate("/");
        return;
      }

      setRegistrationToCancel(null);
      setFeedbackMessage(getErrorMessage(err));
      setFeedbackType("error");
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <div className="page-transition">
      <Navbar />

      <main className="registrations-page">
        <header className="registrations-header">
          <div>
            <p className="eyebrow">EVENTHUB</p>
            <h1>My Registrations</h1>
            <p className="subtitle">
              Keep track of the events you&apos;re attending.
            </p>
          </div>

          <div className="events-actions">
            <button
              type="button"
              className="back-button"
              onClick={() => navigate("/events")}
            >
              ← Back to Events
            </button>
          </div>
        </header>

        {feedbackMessage && (
          <div
            className={`registrations-notice my-events-notice ${feedbackType}`}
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
          <section className="registrations-list">
            {[1, 2, 3].map((n) => (
              <article className="event-card skeleton-card" key={n}>
                <div className="skeleton-cover"></div>
                <div className="skeleton-body">
                  <div className="skeleton-row header-shimmer"></div>
                  <div className="skeleton-row title-shimmer"></div>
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
          <div className="error-message error-banner" role="alert">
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

        {!loading && !error && registrations.length === 0 && (
          <section className="empty-state">
            <div className="empty-icon-wrap" aria-hidden="true">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
            </div>
            <h2>No registrations yet</h2>
            <p>Explore events and register for something interesting.</p>
            <button type="button" onClick={() => navigate("/events")}>
              Explore Events
            </button>
          </section>
        )}

        {!loading && !error && registrations.length > 0 && (
          <section className="registrations-list">
            {registrations.map((registration) => {
              const isStarted = hasEventStarted(
                registration.event_date,
                registration.event_time
              );
              const coverInitial = (
                registration.event_title?.trim().charAt(0) || "E"
              ).toUpperCase();

              return (
                <article
                  className={`event-card ${isStarted ? "is-past" : ""}`}
                  key={registration.id}
                >
                  <div className="event-card-cover">
                    <div className="event-card-cover-fallback" aria-hidden="true">
                      <svg className="event-cover-pattern" width="100%" height="100%">
                        <defs>
                          <pattern
                            id={`reg-cover-dots-${registration.id}`}
                            width="20"
                            height="20"
                            patternUnits="userSpaceOnUse"
                          >
                            <circle cx="2" cy="2" r="1.4" fill="currentColor" />
                          </pattern>
                        </defs>
                        <rect
                          width="100%"
                          height="100%"
                          fill={`url(#reg-cover-dots-${registration.id})`}
                        />
                      </svg>
                      <span className="event-cover-initial">{coverInitial}</span>
                    </div>

                    <span className="event-card-date-badge">
                      {formatDate(registration.event_date)}
                    </span>

                    <span
                      className={`status-label event-card-status-corner ${
                        isStarted ? "past" : ""
                      }`}
                    >
                      {isStarted ? "Completed" : "Registered"}
                    </span>
                  </div>

                  <div className="event-card-body">
                    <h2>{registration.event_title}</h2>

                    <div className="event-details">
                      <p>
                        <span className="detail-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
                        </span>
                        <span>{registration.event_venue}</span>
                      </p>

                      <p>
                        <span className="detail-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                        </span>
                        <span>
                          Registered on {formatDateTime(registration.registered_at)}
                        </span>
                      </p>
                    </div>

                    <div className="event-card-footer">
                      <span className="registration-footer-text">
                        {isStarted
                          ? "Event completed"
                          : registration.is_paid
                          ? "Paid · Non-refundable"
                          : "Seat confirmed"}
                      </span>

                      {!isStarted && !registration.is_paid && (
                        <button
                          type="button"
                          className="cancel-button"
                          onClick={() => openCancelDialog(registration)}
                          disabled={cancellingId === registration.id}
                        >
                          {cancellingId === registration.id
                            ? "Cancelling..."
                            : "Cancel Registration"}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        )}

        {registrationToCancel && (
          <div
            className="confirm-modal-backdrop"
            role="presentation"
            onClick={closeCancelDialog}
          >
            <div
              className="confirm-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="cancel-reg-dialog-title"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="eyebrow">CONFIRM CANCELLATION</p>
              <h2 id="cancel-reg-dialog-title">Cancel Registration?</h2>
              <p className="confirm-modal-text">
                Are you sure you want to cancel your registration for{" "}
                <strong>&ldquo;{registrationToCancel.event_title}&rdquo;</strong>?
              </p>

              <div className="confirm-modal-actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={closeCancelDialog}
                  disabled={cancellingId !== null}
                >
                  Keep Seat
                </button>

                <button
                  type="button"
                  className="confirm-delete-btn"
                  onClick={confirmCancelRegistration}
                  disabled={cancellingId !== null}
                >
                  {cancellingId !== null
                    ? "Cancelling..."
                    : "Yes, Cancel Registration"}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default MyRegistrations;

