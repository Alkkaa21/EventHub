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

      <main className="eh-main">
        <div className="eh-container">
          <header className="eh-page-header">
            <div>
              <p className="eh-eyebrow">Organizer Overview</p>
              <h1 className="eh-page-title">Registration Summary</h1>
              <p className="eh-page-subtitle">
                Total events created and registrations across your schedule.
              </p>
            </div>

            <div className="eh-card-actions">
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => navigate("/my-events")}
              >
                Events I Organize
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

          {error && (
            <div className="eh-alert is-error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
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
            <div className="eh-empty-state" aria-busy="true">
              <p>Loading organizer summary...</p>
            </div>
          ) : (
            <>
              <section
                className="eh-stats-strip"
                aria-label="Organizer summary statistics"
              >
                <div className="eh-stat-cell">
                  <span className="eh-stat-label">Total Events Created</span>
                  <strong className="eh-stat-value">
                    {dashboard.total_events}
                  </strong>
                </div>

                <div className="eh-stat-cell">
                  <span className="eh-stat-label">Total Registrations</span>
                  <strong className="eh-stat-value">
                    {dashboard.total_registrations}
                  </strong>
                </div>
              </section>

              <section className="eh-table-card">
                <h2
                  className="eh-page-title"
                  style={{ fontSize: "1.6rem", marginBottom: "16px" }}
                >
                  Registrations Per Event
                </h2>

                {dashboard.events.length === 0 ? (
                  <div className="eh-empty-state">
                    <p>You haven&rsquo;t created any events yet.</p>
                    <button
                      type="button"
                      className="eh-btn eh-btn-primary"
                      onClick={() => navigate("/create-event")}
                    >
                      Create Your First Event
                    </button>
                  </div>
                ) : (
                  <div className="eh-table-wrap">
                    <table className="eh-table">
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
                            <td style={{ fontWeight: 600 }}>{ev.title}</td>
                            <td>
                              {formatDate(ev.date)} · {formatTime(ev.time)}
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
        </div>
      </main>
    </div>
  );
}

export default Dashboard;
