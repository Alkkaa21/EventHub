import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE } from "../api";

const UPCOMING_EVENTS_URL = `${API_BASE}/events/?upcoming=true`;

function formatDate(dateString) {
  if (!dateString) return "TBA";
  const parsed = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateString;
  return parsed.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatTime(timeString) {
  if (!timeString) return "";
  const [hours, minutes] = timeString.split(":");
  const date = new Date();
  date.setHours(Number(hours), Number(minutes), 0, 0);
  return date.toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function formatShortDate(dateString) {
  if (!dateString) return "TBA";
  const parsed = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateString;
  return parsed
    .toLocaleDateString("en-IN", { day: "2-digit", month: "short" })
    .toUpperCase();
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

function Landing() {
  const navigate = useNavigate();

  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusMessage, setStatusMessage] = useState("");
  const [brokenImages, setBrokenImages] = useState({});

  useEffect(() => {
    const controller = new AbortController();

    async function loadUpcomingEvents() {
      try {
        const response = await fetch(UPCOMING_EVENTS_URL, {
          signal: controller.signal,
        });

        if (response.status === 401 || response.status === 403) {
          setStatusMessage(
            "Sign in to browse upcoming events and claim your ticket."
          );
          setEvents([]);
          return;
        }

        if (!response.ok) {
          setStatusMessage("Unable to load upcoming events right now.");
          setEvents([]);
          return;
        }

        const data = await response.json();
        const items = Array.isArray(data) ? data : data.results || [];
        setEvents(items);
        setStatusMessage(
          items.length === 0 ? "No upcoming events are scheduled right now." : ""
        );
      } catch (err) {
        if (err.name === "AbortError") return;
        setStatusMessage("Unable to connect to the EventHub API.");
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    loadUpcomingEvents();
    return () => controller.abort();
  }, []);

  const leadEvent = events[0] || null;
  const heroQueueEvents = events.slice(1, 3);
  const upcomingGridEvents = events.slice(0, 6);

  return (
    <div className="page-transition">
      <Navbar />

      <main>
        {/* 1. Hero Section — Editorial Playbill */}
        <section className="eh-hero" aria-labelledby="hero-heading">
          <div className="eh-container eh-hero-grid">
            <div>
              <div className="eh-hero-kicker-row">
                <span className="eh-hero-kicker-rule" aria-hidden="true" />
                <p className="eh-hero-kicker">
                  Curated gatherings &amp; live ticketing
                </p>
              </div>
              <h1 id="hero-heading" className="eh-hero-title">
                Discover events <em>worth showing up for.</em>
              </h1>
              <p className="eh-hero-subtitle">
                EventHub connects attendees and organizers in one place—browse
                upcoming sessions, register in seconds, carry your private QR
                ticket, and check in smoothly at the door.
              </p>

              <div className="eh-hero-cta">
                <button
                  type="button"
                  className="eh-btn eh-btn-primary eh-btn-lg"
                  onClick={() => navigate("/events")}
                >
                  <span>Explore Events</span>
                  <span className="eh-btn-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
                <button
                  type="button"
                  className="eh-btn eh-btn-secondary eh-btn-lg"
                  onClick={() => navigate("/create-event")}
                >
                  Host an Event
                </button>
              </div>
            </div>

            <aside
              className="eh-hero-playbill"
              aria-label="Upcoming highlights"
            >
              {loading ? (
                <div className="eh-playbill-lead-body">
                  <p className="eh-playbill-queue-label">On the calendar</p>
                  <p style={{ margin: 0 }}>Loading upcoming schedule...</p>
                </div>
              ) : leadEvent ? (
                <>
                  <div
                    className="eh-playbill-lead"
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate("/events")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        navigate("/events");
                      }
                    }}
                  >
                    <div className="eh-playbill-media">
                      {(leadEvent.image_url ||
                        leadEvent.image ||
                        leadEvent.cover_image) &&
                      !brokenImages[`hero-${leadEvent.id}`] ? (
                        <img
                          src={
                            leadEvent.image_url ||
                            leadEvent.image ||
                            leadEvent.cover_image
                          }
                          alt={leadEvent.title}
                          className="eh-playbill-img"
                          onError={() =>
                            setBrokenImages((prev) => ({
                              ...prev,
                              [`hero-${leadEvent.id}`]: true,
                            }))
                          }
                        />
                      ) : (
                        <div
                          className="eh-playbill-fallback"
                          aria-hidden="true"
                        >
                          <span className="eh-playbill-fallback-date">
                            {formatShortDate(leadEvent.date)}
                          </span>
                          <span className="eh-playbill-fallback-venue">
                            {leadEvent.venue}
                          </span>
                        </div>
                      )}
                      <span className="eh-playbill-stamp">Next Up</span>
                    </div>

                    <div className="eh-playbill-lead-body">
                      <p className="eh-playbill-meta-top">
                        <span>
                          {formatDate(leadEvent.date)}
                          {leadEvent.time
                            ? ` · ${formatTime(leadEvent.time)}`
                            : ""}
                        </span>
                        <span>{formatPrice(leadEvent.price)}</span>
                      </p>
                      <h2 className="eh-playbill-lead-title">
                        {leadEvent.title}
                      </h2>
                      <p className="eh-playbill-lead-venue">
                        {leadEvent.venue}
                      </p>
                    </div>
                  </div>

                  {heroQueueEvents.length > 0 && (
                    <div className="eh-playbill-queue">
                      <p className="eh-playbill-queue-label">Also coming up</p>
                      <ul className="eh-hero-panel-list">
                        {heroQueueEvents.map((ev) => (
                          <li
                            key={ev.id}
                            className="eh-hero-panel-item"
                            onClick={() => navigate("/events")}
                          >
                            <div>
                              <p className="eh-hero-panel-title">{ev.title}</p>
                              <span className="eh-hero-panel-meta">
                                {ev.venue}
                              </span>
                            </div>
                            <span className="eh-hero-panel-meta">
                              {formatShortDate(ev.date)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : (
                <div className="eh-playbill-lead-body">
                  <p className="eh-playbill-queue-label">On the calendar</p>
                  <p style={{ margin: 0 }}>
                    {statusMessage ||
                      "New events published by organizers appear here automatically."}
                  </p>
                </div>
              )}
            </aside>
          </div>
        </section>

        {/* 1b. High-contrast Pulse Band */}
        <section className="eh-pulse-bar" aria-label="EventHub highlights">
          <div className="eh-container eh-pulse-grid">
            <div className="eh-pulse-cell">
              <span className="eh-pulse-label">On Calendar</span>
              <span className="eh-pulse-value">
                {loading
                  ? "Checking schedule"
                  : events.length > 0
                    ? `${events.length} Upcoming ${events.length === 1 ? "Event" : "Events"}`
                    : "Open for Hosts"}
              </span>
            </div>
            <div className="eh-pulse-cell">
              <span className="eh-pulse-label">Registration</span>
              <span className="eh-pulse-value">Live Capacity Guard</span>
            </div>
            <div className="eh-pulse-cell">
              <span className="eh-pulse-label">Entry Pass</span>
              <span className="eh-pulse-value">Private QR Tickets</span>
            </div>
            <div className="eh-pulse-cell">
              <span className="eh-pulse-label">Door Check-In</span>
              <span className="eh-pulse-value">Organizer Verified</span>
            </div>
          </div>
        </section>

        {/* 2. Upcoming Events — Consistent 3-Column Grid */}
        <section className="eh-section" aria-labelledby="upcoming-heading">
          <div className="eh-container">
            <div className="eh-section-header">
              <div>
                <p className="eh-eyebrow">Upcoming Program</p>
                <h2 id="upcoming-heading" className="eh-section-title">
                  What&rsquo;s on next
                </h2>
              </div>
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => navigate("/events")}
              >
                <span>View all events</span>
                <span className="eh-btn-arrow" aria-hidden="true">
                  →
                </span>
              </button>
            </div>

            {loading ? (
              <p>Loading upcoming events...</p>
            ) : statusMessage ? (
              <div className="eh-empty-state">
                <p>{statusMessage}</p>
                <button
                  type="button"
                  className="eh-btn eh-btn-primary"
                  onClick={() => navigate("/create-event")}
                >
                  Host an Event
                </button>
              </div>
            ) : (
              <div className="eh-landing-events-grid">
                {upcomingGridEvents.map((ev) => {
                  const imageSrc = ev.image_url || ev.image || ev.cover_image;
                  const showImage = Boolean(imageSrc) && !brokenImages[ev.id];
                  const spotsLeft = Math.max(0, Number(ev.spots_left ?? 0));

                  return (
                    <article
                      key={ev.id}
                      className="eh-event-card"
                      onClick={() => navigate("/events")}
                    >
                      <div className="eh-card-media">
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
                            <span className="eh-card-fallback-date">
                              {formatShortDate(ev.date)}
                            </span>
                            <span className="eh-card-fallback-year">
                              {ev.venue}
                            </span>
                          </div>
                        )}
                        {showImage && (
                          <span className="eh-card-date-stamp">
                            {formatShortDate(ev.date)}
                          </span>
                        )}
                      </div>

                      <div className="eh-card-body">
                        <p className="eh-card-date">
                          {formatDate(ev.date)}
                          {ev.time ? ` · ${formatTime(ev.time)}` : ""}
                        </p>
                        <h3 className="eh-card-title">{ev.title}</h3>
                        <p className="eh-card-venue">{ev.venue}</p>
                        <div className="eh-card-footer">
                          <div className="eh-card-price-block">
                            <strong>{formatPrice(ev.price)}</strong>
                            <span>
                              {spotsLeft === 0
                                ? "Sold out"
                                : `${spotsLeft} spots left`}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="eh-btn eh-btn-primary eh-btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate("/events");
                            }}
                          >
                            Register
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* 3. How EventHub Works — Ruled Editorial Columns */}
        <section
          className="eh-section eh-section-champagne"
          aria-labelledby="how-heading"
        >
          <div className="eh-container">
            <div className="eh-section-header">
              <div>
                <p className="eh-eyebrow">How it works</p>
                <h2 id="how-heading" className="eh-section-title">
                  From discovery to the front door
                </h2>
              </div>
            </div>

            <div className="eh-steps-grid">
              <article className="eh-step-card">
                <div className="eh-step-icon-wrap" aria-hidden="true">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                </div>
                <span className="eh-step-num">Step 01</span>
                <h3>Discover</h3>
                <p>
                  Search upcoming workshops, talks, and gatherings by date,
                  price, and availability.
                </p>
              </article>

              <article className="eh-step-card">
                <div className="eh-step-icon-wrap" aria-hidden="true">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
                    <line x1="16" x2="16" y1="2" y2="6" />
                    <line x1="8" x2="8" y1="2" y2="6" />
                    <line x1="3" x2="21" y1="10" y2="10" />
                  </svg>
                </div>
                <span className="eh-step-num">Step 02</span>
                <h3>Register</h3>
                <p>
                  Claim your spot with live capacity checks and receive an
                  instant confirmation email.
                </p>
              </article>

              <article className="eh-step-card">
                <div className="eh-step-icon-wrap" aria-hidden="true">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect width="5" height="5" x="3" y="3" rx="1" />
                    <rect width="5" height="5" x="16" y="3" rx="1" />
                    <rect width="5" height="5" x="3" y="16" rx="1" />
                    <path d="M21 16h-3a2 2 0 0 0-2 2v3" />
                    <path d="M21 21v.01" />
                    <path d="M12 7v3a2 2 0 0 1-2 2H7" />
                    <path d="M3 12h.01" />
                    <path d="M12 3h.01" />
                    <path d="M12 16v.01" />
                    <path d="M16 12h1" />
                    <path d="M21 12v.01" />
                    <path d="M12 21v-1" />
                  </svg>
                </div>
                <span className="eh-step-num">Step 03</span>
                <h3>Get your ticket</h3>
                <p>
                  Access your personal QR pass anytime inside My Registrations
                  &amp; Tickets.
                </p>
              </article>

              <article className="eh-step-card">
                <div className="eh-step-icon-wrap" aria-hidden="true">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                    <polyline points="22 4 12 14.01 9 11.01" />
                  </svg>
                </div>
                <span className="eh-step-num">Step 04</span>
                <h3>Attend</h3>
                <p>
                  Present your QR code at the venue for fast, single-use
                  organizer check-in.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* 4. Organizer Section — High-contrast Charcoal Band */}
        <section
          className="eh-section eh-section-dark"
          aria-labelledby="organizer-heading"
        >
          <div className="eh-container eh-split-grid">
            <div>
              <p className="eh-eyebrow">For Organizers</p>
              <h2 id="organizer-heading" className="eh-section-title">
                Publish, track, and welcome attendees without friction.
              </h2>
              <ul className="eh-feature-list">
                <li>
                  Create and edit events with real-time capacity protection.
                </li>
                <li>
                  View registration counts per event in your organizer overview.
                </li>
                <li>
                  Prevent deletion of events with active registrations or past
                  start times.
                </li>
              </ul>
              <button
                type="button"
                className="eh-btn eh-btn-primary eh-btn-lg"
                onClick={() => navigate("/create-event")}
              >
                <span>Host an Event</span>
                <span className="eh-btn-arrow" aria-hidden="true">
                  →
                </span>
              </button>
            </div>

            <div className="eh-editorial-card">
              <p className="eh-eyebrow">Door Check-In</p>
              <h3 className="eh-section-title">
                Built-in QR ticket verification
              </h3>
              <p className="eh-section-lead">
                Only the organizer who owns the event can check in its tickets.
                Atomic backend validation blocks invalid tokens, cancelled
                passes, and duplicate scans automatically.
              </p>

              <div className="eh-editorial-card-divider" />

              <div className="eh-editorial-pass-meta">
                <div>
                  <span>Validation</span>
                  <strong>Single-use atomic scan</strong>
                </div>
                <div>
                  <span>Fallback</span>
                  <strong>Manual organizer entry</strong>
                </div>
              </div>

              <div style={{ marginTop: "24px" }}>
                <button
                  type="button"
                  className="eh-btn eh-btn-dark"
                  onClick={() => navigate("/my-events")}
                >
                  <span>Manage My Events</span>
                  <span className="eh-btn-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 5. Final CTA — Warm Terracotta Statement Band */}
        <section
          className="eh-section eh-section-terracotta"
          aria-labelledby="cta-heading"
        >
          <div className="eh-container eh-split-grid">
            <div>
              <p className="eh-eyebrow">Get Started</p>
              <h2 id="cta-heading" className="eh-section-title">
                Ready for your next room?
              </h2>
            </div>
            <div className="eh-hero-cta">
              <button
                type="button"
                className="eh-btn eh-btn-primary eh-btn-lg"
                onClick={() => navigate("/events")}
              >
                <span>Explore Events</span>
                <span className="eh-btn-arrow" aria-hidden="true">
                  →
                </span>
              </button>
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-lg"
                onClick={() => navigate("/register")}
              >
                Create Account
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* 6. Footer */}
      <footer className="eh-footer">
        <div className="eh-container eh-footer-inner">
          <div>
            <strong
              style={{
                fontFamily: "var(--font-heading)",
                fontSize: "1.2rem",
                fontWeight: 700,
                letterSpacing: "-0.025em",
              }}
            >
              EventHub
            </strong>
            <p
              style={{
                margin: "4px 0 0",
                fontSize: "0.86rem",
                color: "rgba(237, 228, 211, 0.72)",
              }}
            >
              Curated event discovery, registration, and private QR check-in.
            </p>
          </div>

          <div className="eh-footer-links">
            <button type="button" onClick={() => navigate("/events")}>
              Explore
            </button>
            <button type="button" onClick={() => navigate("/create-event")}>
              Host an Event
            </button>
            <button type="button" onClick={() => navigate("/my-tickets")}>
              My Tickets
            </button>
            <button type="button" onClick={() => navigate("/login")}>
              Login
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default Landing;
