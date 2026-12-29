import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE, apiFetch } from "../api";
import { getErrorMessage, throwIfNotOk } from "../errors";

const DASHBOARD_URL = `${API_BASE}/events/organizer/dashboard/`;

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

function Dashboard() {
  const navigate = useNavigate();

  const [dashboard, setDashboard] = useState({
    total_events: 0,
    total_registrations: 0,
    events: [],
  });
  const [loadedKey, setLoadedKey] = useState(-1);
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState("");

  const loading = loadedKey !== retryKey;

  useEffect(() => {
    const controller = new AbortController();

    async function fetchDashboard() {
      try {
        const response = await apiFetch(DASHBOARD_URL, {
          signal: controller.signal,
        });
        await throwIfNotOk(response);

        const data = await response.json();
        setError("");
        setDashboard({
          total_events: data.total_events ?? 0,
          total_registrations: data.total_registrations ?? 0,
          events: Array.isArray(data.events) ? data.events : [],
        });
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(getErrorMessage(err));
      } finally {
        if (!controller.signal.aborted) {
          setLoadedKey(retryKey);
        }
      }
    }

    fetchDashboard();
    return () => controller.abort();
  }, [retryKey]);

  return (
    <div className="page-transition">
      <Navbar />

      <main className="events-page dashboard-page">
        <header className="events-header">
          <div>
            <p className="eyebrow">ORGANIZER OVERVIEW</p>
            <h1>Organizer Dashboard</h1>
            <p className="events-subtitle">
              Track your created events and total registrations across them.
            </p>
          </div>

          <div className="events-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => navigate("/my-events")}
            >
              Manage My Events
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

        {error && (
          <div className="error-message error-banner" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="retry-button"
              onClick={() => {
                setError("");
                setRetryKey((prev) => prev + 1);
              }}
            >
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="dashboard-stats-grid" aria-busy="true">
            <div className="dashboard-stat-card">
              <div className="skeleton skeleton-title" />
              <div className="skeleton skeleton-text" />
            </div>
            <div className="dashboard-stat-card">
              <div className="skeleton skeleton-title" />
              <div className="skeleton skeleton-text" />
            </div>
          </div>
        ) : (
          <>
            <section
              className="dashboard-stats-grid"
              aria-label="Organizer summary statistics"
            >
              <article className="dashboard-stat-card">
                <span className="dashboard-stat-label">Total Events Created</span>
                <strong className="dashboard-stat-value">
                  {dashboard.total_events}
                </strong>
              </article>

              <article className="dashboard-stat-card">
                <span className="dashboard-stat-label">
                  Total Registrations
                </span>
                <strong className="dashboard-stat-value">
                  {dashboard.total_registrations}
                </strong>
              </article>
            </section>

            <section className="dashboard-table-card">
              <div className="dashboard-table-header">
                <h2>Registrations Per Event</h2>
              </div>

              {dashboard.events.length === 0 ? (
                <div className="events-state">
                  <p>You haven&rsquo;t created any events yet.</p>
                  <button
                    type="button"
                    className="header-cta-button"
                    onClick={() => navigate("/create-event")}
                  >
                    Create Your First Event
                  </button>
                </div>
              ) : (
                <div className="dashboard-table-wrap">
                  <table className="dashboard-table">
                    <thead>
                      <tr>
                        <th>Event</th>
                        <th>Date &amp; Time</th>
                        <th>Venue</th>
                        <th>Registrations</th>
                        <th>Spots Left</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dashboard.events.map((ev) => (
                        <tr key={ev.id}>
                          <td className="dashboard-event-title">{ev.title}</td>
                          <td>
                            {formatDate(ev.date)} &middot; {formatTime(ev.time)}
                          </td>
                          <td>{ev.venue}</td>
                          <td>
                            <strong>{ev.registered_count}</strong> /{" "}
                            {ev.capacity}
                          </td>
                          <td>{ev.spots_left}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

export default Dashboard;
