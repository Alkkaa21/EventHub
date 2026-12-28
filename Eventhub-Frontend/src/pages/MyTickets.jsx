import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE, apiFetch } from "../api";
import { getErrorMessage, throwIfNotOk } from "../errors";

const MY_TICKETS_URL = `${API_BASE}/events/my-tickets/`;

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

function MyTickets() {
  const navigate = useNavigate();

  const [tickets, setTickets] = useState([]);
  const [loadedKey, setLoadedKey] = useState(-1);
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState("");

  const loading = loadedKey !== retryKey;

  useEffect(() => {
    const controller = new AbortController();

    async function fetchTickets() {
      try {
        const response = await apiFetch(MY_TICKETS_URL, {
          signal: controller.signal,
        });
        await throwIfNotOk(response);

        const data = await response.json();
        setError("");
        setTickets(Array.isArray(data) ? data : data.results || []);
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(getErrorMessage(err));
      } finally {
        if (!controller.signal.aborted) {
          setLoadedKey(retryKey);
        }
      }
    }

    fetchTickets();

    return () => controller.abort();
  }, [retryKey]);

  return (
    <div className="page-transition">
      <Navbar />

      <main className="registrations-page tickets-page">
        <header className="registrations-header">
          <div>
            <p className="eyebrow">EVENTHUB</p>
            <h1>My Tickets</h1>
            <p className="subtitle">
              Show your QR code at the event entrance for check-in.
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

        {loading && (
          <section className="tickets-grid" aria-label="Loading tickets">
            {[1, 2].map((n) => (
              <article className="event-card skeleton-card ticket-card" key={n}>
                <div className="skeleton-cover"></div>
                <div className="skeleton-body">
                  <div className="skeleton-row header-shimmer"></div>
                  <div className="skeleton-row title-shimmer"></div>
                  <div className="skeleton-details">
                    <div className="skeleton-row meta-shimmer"></div>
                    <div className="skeleton-row meta-shimmer"></div>
                  </div>
                  <div className="ticket-qr-skeleton"></div>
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

        {!loading && !error && tickets.length === 0 && (
          <section className="empty-state">
            <div className="empty-icon-wrap" aria-hidden="true">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7" />
                <rect x="14" y="3" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" />
                <rect x="14" y="14" width="3" height="3" />
                <rect x="18" y="18" width="3" height="3" />
              </svg>
            </div>
            <h2>No tickets yet</h2>
            <p>Register for an event to receive your QR ticket here.</p>
            <button type="button" onClick={() => navigate("/events")}>
              Explore Events
            </button>
          </section>
        )}

        {!loading && !error && tickets.length > 0 && (
          <section className="tickets-grid" aria-label="Your event tickets">
            {tickets.map((ticket) => {
              const isCancelled = !ticket.is_valid || ticket.status === "cancelled";

              return (
                <article
                  className={`event-card ticket-card ${isCancelled ? "is-cancelled" : ""}`}
                  key={ticket.id}
                >
                  <div className="ticket-card-header">
                    <div>
                      <span className="ticket-date-label">
                        {formatDate(ticket.event_date)} · {formatTime(ticket.event_time)}
                      </span>
                      <h2>{ticket.event_title}</h2>
                    </div>

                    <span
                      className={`ticket-status-badge ${isCancelled ? "cancelled" : "valid"}`}
                    >
                      {isCancelled ? "Cancelled" : "Valid"}
                    </span>
                  </div>

                  <div className="ticket-card-body">
                    <div className="event-details">
                      <p>
                        <span className="detail-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
                            <circle cx="12" cy="10" r="3"></circle>
                          </svg>
                        </span>
                        <span>{ticket.event_venue}</span>
                      </p>
                    </div>

                    {isCancelled ? (
                      <div className="ticket-cancelled-box" role="note">
                        <p>This ticket is no longer valid because the registration was cancelled.</p>
                      </div>
                    ) : (
                      <div className="ticket-qr-wrapper">
                        <div className="ticket-qr-frame">
                          <img
                            src={ticket.qr_code}
                            alt={`QR code ticket for ${ticket.event_title}`}
                            className="ticket-qr-image"
                          />
                        </div>
                        <p className="ticket-token-label">
                          Ticket ID: <code>{ticket.token.slice(0, 12)}…</code>
                        </p>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>
    </div>
  );
}

export default MyTickets;
