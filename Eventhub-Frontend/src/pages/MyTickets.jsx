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

const MY_TICKETS_URL = `${API_BASE}/events/my-tickets/`;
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

function formatDateTime(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString("en-IN", {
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
  const eventDateTime = new Date(`${date}T${time || "00:00:00"}`);
  return eventDateTime.getTime() <= Date.now();
}

function formatPassRef(ticketId) {
  if (ticketId === null || ticketId === undefined) return "Unavailable";
  return `EH-${String(ticketId).padStart(4, "0")}`;
}

function MyTickets() {
  const navigate = useNavigate();

  const [tickets, setTickets] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [activeTab, setActiveTab] = useState("upcoming");
  const [loadedKey, setLoadedKey] = useState(-1);
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState({ message: "", type: "" });
  const [detailTicket, setDetailTicket] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);

  const loading = loadedKey !== retryKey;

  useEffect(() => {
    const controller = new AbortController();

    async function fetchBookings() {
      try {
        const [ticketsRes, regsRes] = await Promise.all([
          apiFetch(MY_TICKETS_URL, { signal: controller.signal }),
          apiFetch(MY_REGISTRATIONS_URL, { signal: controller.signal }),
        ]);
        await throwIfNotOk(ticketsRes);
        await throwIfNotOk(regsRes);

        const [ticketsData, regsData] = await Promise.all([
          ticketsRes.json(),
          regsRes.json(),
        ]);

        setError("");
        setTickets(
          Array.isArray(ticketsData) ? ticketsData : ticketsData.results || []
        );
        setRegistrations(
          Array.isArray(regsData) ? regsData : regsData.results || []
        );
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(getErrorMessage(err));
      } finally {
        if (!controller.signal.aborted) {
          setLoadedKey(retryKey);
        }
      }
    }

    fetchBookings();
    return () => controller.abort();
  }, [retryKey]);

  const registrationByEventId = new Map();
  registrations.forEach((reg) => {
    registrationByEventId.set(reg.event, reg);
  });

  const categorized = {
    upcoming: [],
    past: [],
    cancelled: [],
  };

  tickets.forEach((ticket) => {
    const isCancelled = !ticket.is_valid || ticket.status === "cancelled";
    if (isCancelled) {
      categorized.cancelled.push(ticket);
    } else if (hasEventStarted(ticket.event_date, ticket.event_time)) {
      categorized.past.push(ticket);
    } else {
      categorized.upcoming.push(ticket);
    }
  });

  const visibleTickets = categorized[activeTab] || [];

  async function confirmCancel() {
    if (!cancelTarget) return;
    const { registration, ticket } = cancelTarget;
    setCancellingId(registration.id);
    setFeedback({ message: "", type: "" });

    try {
      const response = await apiFetch(
        `${CANCEL_REGISTRATION_BASE_URL}${registration.id}/`,
        { method: "DELETE" }
      );
      await throwIfNotOk(response);

      setRegistrations((prev) => prev.filter((r) => r.id !== registration.id));
      setTickets((prev) =>
        prev.map((t) =>
          t.id === ticket.id
            ? {
                ...t,
                status: "cancelled",
                is_valid: false,
                qr_code: null,
                cancelled_at: new Date().toISOString(),
              }
            : t
        )
      );
      setCancelTarget(null);
      setFeedback({
        message: `Cancelled your registration for "${ticket.event_title}".`,
        type: "success",
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSessionExpiredNotice();
        clearAuthTokens();
        navigate("/login");
        return;
      }
      setCancelTarget(null);
      setFeedback({ message: getErrorMessage(err), type: "error" });
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <div className="page-transition">
      <Navbar />

      <main className="eh-main">
        <div className="eh-container">
          <header className="eh-page-header">
            <div>
              <p className="eh-eyebrow">Attendee Passbook</p>
              <h1 className="eh-page-title">My EventHub</h1>
              <p className="eh-page-subtitle">
                Your registrations, digital QR tickets, and check-in status in
                one place.
              </p>
            </div>

            <button
              type="button"
              className="eh-btn eh-btn-secondary eh-btn-sm"
              onClick={() => navigate("/events")}
            >
              Explore Events
            </button>
          </header>

          {feedback.message && (
            <div
              className={`eh-alert ${
                feedback.type === "error" ? "is-error" : "is-success"
              }`}
              role={feedback.type === "error" ? "alert" : "status"}
            >
              <span>{feedback.message}</span>
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => setFeedback({ message: "", type: "" })}
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="eh-tabs" role="tablist" aria-label="Ticket status">
            {[
              { id: "upcoming", label: `Upcoming (${categorized.upcoming.length})` },
              { id: "past", label: `Past (${categorized.past.length})` },
              { id: "cancelled", label: `Cancelled (${categorized.cancelled.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`eh-tab ${activeTab === tab.id ? "is-active" : ""}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {loading && (
            <div className="eh-empty-state" aria-busy="true">
              <p>Loading your registrations and tickets...</p>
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

          {!loading && !error && tickets.length === 0 && (
            <section className="eh-empty-state">
              <h2>No registrations or tickets yet</h2>
              <p>
                Register for an upcoming event to receive your QR ticket here.
              </p>
              <button
                type="button"
                className="eh-btn eh-btn-primary"
                onClick={() => navigate("/events")}
              >
                Explore Events
              </button>
            </section>
          )}

          {!loading && !error && tickets.length > 0 && visibleTickets.length === 0 && (
            <section className="eh-empty-state">
              <h2>No {activeTab} tickets</h2>
              <p>Switch tabs above to view your other bookings.</p>
            </section>
          )}

          {!loading && !error && visibleTickets.length > 0 && (
            <section
              className="eh-bookings-grid"
              aria-label={`${activeTab} registrations and tickets`}
            >
              {visibleTickets.map((ticket) => {
                const isCancelled =
                  !ticket.is_valid || ticket.status === "cancelled";
                const isCheckedIn =
                  Boolean(ticket.is_checked_in) || Boolean(ticket.checked_in_at);
                const registration = !isCancelled
                  ? registrationByEventId.get(ticket.event)
                  : null;
                const canCancel =
                  Boolean(registration) &&
                  !isCancelled &&
                  !hasEventStarted(ticket.event_date, ticket.event_time);

                return (
                  <article
                    key={ticket.id}
                    className={`eh-ticket-card ${isCancelled ? "is-cancelled" : ""}`}
                  >
                    <div className="eh-ticket-header">
                      <div>
                        <p className="eh-card-date">
                          {formatDate(ticket.event_date)} ·{" "}
                          {formatTime(ticket.event_time)}
                        </p>
                        <h2 className="eh-card-title">{ticket.event_title}</h2>
                        <p className="eh-card-venue">{ticket.event_venue}</p>
                      </div>

                      <span
                        className={`eh-status-tag ${
                          isCancelled
                            ? "is-cancelled"
                            : isCheckedIn
                              ? "is-checked"
                              : "is-valid"
                        }`}
                      >
                        {isCancelled
                          ? "Cancelled"
                          : isCheckedIn
                            ? "Checked In"
                            : "Valid Ticket"}
                      </span>
                    </div>

                    <div className="eh-ticket-body">
                      <div>
                        {isCancelled ? (
                          <p style={{ margin: 0, color: "var(--color-muted)" }}>
                            This registration was cancelled. The QR ticket is
                            inactive and cannot be used for entry.
                          </p>
                        ) : (
                          <>
                            <p style={{ margin: "0 0 8px", fontSize: "0.9rem" }}>
                              <strong>Pass Ref:</strong>{" "}
                              <code className="eh-pass-ref">
                                {formatPassRef(ticket.id)}
                              </code>
                            </p>
                            {isCheckedIn && ticket.checked_in_at && (
                              <p
                                style={{
                                  margin: "0 0 6px",
                                  fontSize: "0.86rem",
                                  color: "var(--color-muted)",
                                }}
                              >
                                Checked in at {formatDateTime(ticket.checked_in_at)}
                              </p>
                            )}
                            {registration?.registered_at && (
                              <p
                                style={{
                                  margin: 0,
                                  fontSize: "0.84rem",
                                  color: "var(--color-muted)",
                                }}
                              >
                                Registered on{" "}
                                {formatDateTime(registration.registered_at)}
                              </p>
                            )}
                          </>
                        )}
                      </div>

                      {!isCancelled && ticket.qr_code && (
                        <div className="eh-ticket-qr-box">
                          <img
                            src={ticket.qr_code}
                            alt={`QR code ticket for ${ticket.event_title}`}
                            className="eh-ticket-qr-img"
                          />
                        </div>
                      )}
                    </div>

                    <div className="eh-ticket-actions">
                      <button
                        type="button"
                        className="eh-btn eh-btn-secondary eh-btn-sm"
                        onClick={() => setDetailTicket(ticket)}
                      >
                        View Details
                      </button>

                      {canCancel && !ticket.is_paid && (
                        <button
                          type="button"
                          className="eh-btn eh-btn-danger eh-btn-sm"
                          onClick={() =>
                            setCancelTarget({ registration, ticket })
                          }
                        >
                          Cancel Registration
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </section>
          )}
        </div>
      </main>

      {/* Ticket Details Modal */}
      {detailTicket && (
        <div
          className="eh-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="eh-ticket-detail-title"
          onClick={() => setDetailTicket(null)}
        >
          <div className="eh-modal" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="eh-modal-close"
              onClick={() => setDetailTicket(null)}
              aria-label="Close ticket details"
            >
              ×
            </button>
            <p className="eh-eyebrow">Ticket Details</p>
            <h2
              id="eh-ticket-detail-title"
              className="eh-page-title"
              style={{ fontSize: "1.9rem", marginBottom: "10px" }}
            >
              {detailTicket.event_title}
            </h2>
            <p style={{ margin: "0 0 6px" }}>
              <strong>Date &amp; Time:</strong>{" "}
              {formatDate(detailTicket.event_date)} ·{" "}
              {formatTime(detailTicket.event_time)}
            </p>
            <p style={{ margin: "0 0 6px" }}>
              <strong>Venue:</strong> {detailTicket.event_venue}
            </p>
            <p style={{ margin: "0 0 6px" }}>
              <strong>Status:</strong>{" "}
              {!detailTicket.is_valid || detailTicket.status === "cancelled"
                ? "Cancelled"
                : detailTicket.is_checked_in || detailTicket.checked_in_at
                  ? "Checked In"
                  : "Valid"}
            </p>
            <p style={{ margin: "0 0 12px" }}>
              <strong>Pass Ref:</strong>{" "}
              <code className="eh-pass-ref">
                {formatPassRef(detailTicket.id)}
              </code>
            </p>
            <p
              style={{
                margin: "0 0 16px",
                fontSize: "0.86rem",
                color: "var(--color-muted)",
              }}
            >
              Present this QR code at the venue entrance for check-in. Your
              private entry token is encoded inside the QR code and is never
              shown as text.
            </p>
            {detailTicket.is_valid &&
              detailTicket.status !== "cancelled" &&
              detailTicket.qr_code && (
                <div
                  className="eh-ticket-qr-box"
                  style={{ width: "fit-content", margin: "0 auto" }}
                >
                  <img
                    src={detailTicket.qr_code}
                    alt={`QR code for ${detailTicket.event_title}`}
                    className="eh-ticket-qr-img"
                    style={{ width: "180px", height: "180px" }}
                  />
                </div>
              )}
          </div>
        </div>
      )}

      {/* Cancel Registration Confirmation Modal */}
      {cancelTarget && (
        <div
          className="eh-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="eh-cancel-reg-title"
          onClick={() => (cancellingId === null ? setCancelTarget(null) : null)}
        >
          <div className="eh-modal" onClick={(e) => e.stopPropagation()}>
            <p className="eh-eyebrow">Cancel Registration</p>
            <h2
              id="eh-cancel-reg-title"
              className="eh-page-title"
              style={{ fontSize: "1.8rem", marginBottom: "10px" }}
            >
              {cancelTarget.ticket.event_title}
            </h2>
            <p style={{ margin: "0 0 18px", color: "var(--color-muted)" }}>
              Cancelling frees up your spot and invalidates your current QR
              ticket. You can re-register later if capacity remains.
            </p>
            <div className="eh-card-actions">
              <button
                type="button"
                className="eh-btn eh-btn-secondary"
                disabled={cancellingId !== null}
                onClick={() => setCancelTarget(null)}
              >
                Keep Ticket
              </button>
              <button
                type="button"
                className="eh-btn eh-btn-danger"
                disabled={cancellingId !== null}
                onClick={confirmCancel}
              >
                {cancellingId !== null ? "Cancelling..." : "Confirm Cancel"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default MyTickets;
