import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Html5Qrcode } from "html5-qrcode";
import Navbar from "../components/Navbar";
import { API_BASE, apiFetch, clearAuthTokens } from "../api";
import { ApiError, getErrorMessage, setSessionExpiredNotice } from "../errors";

const MY_EVENTS_URL = `${API_BASE}/events/my-events/`;
const CHECK_IN_URL = `${API_BASE}/events/tickets/check-in/`;
const SCANNER_REGION_ID = "eventhub-qr-reader";

function formatCheckInTime(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

function Scanner() {
  const { eventId } = useParams();
  const navigate = useNavigate();

  const [myEvents, setMyEvents] = useState([]);
  const [selectedEventId, setSelectedEventId] = useState(eventId || "");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [manualToken, setManualToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [recentScans, setRecentScans] = useState([]);

  const scannerRef = useRef(null);
  const isProcessingRef = useRef(false);
  const lastScanRef = useRef({ token: "", timestamp: 0 });
  const selectedEventIdRef = useRef(selectedEventId);

  useEffect(() => {
    selectedEventIdRef.current = selectedEventId;
  }, [selectedEventId]);

  const isHttpsOrLocal =
    typeof window !== "undefined" ? window.isSecureContext : true;

  useEffect(() => {
    const controller = new AbortController();

    async function fetchOrganizerEvents() {
      try {
        const response = await apiFetch(MY_EVENTS_URL, {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const data = await response.json();
        setMyEvents(Array.isArray(data) ? data : data.results || []);
      } catch (err) {
        if (err.name !== "AbortError") {
          // Non-fatal: organizer can still scan across all their events
        }
      }
    }

    fetchOrganizerEvents();
    return () => controller.abort();
  }, []);

  const stopCamera = useCallback(async () => {
    const scanner = scannerRef.current;
    if (!scanner) {
      setCameraActive(false);
      return;
    }

    try {
      if (scanner.isScanning) {
        await scanner.stop();
      }
    } catch {
      // Ignore stop errors during cleanup
    }

    try {
      scanner.clear();
    } catch {
      // Ignore clear errors
    }

    scannerRef.current = null;
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const submitTokenForCheckIn = useCallback(
    async (rawToken) => {
      const token = (rawToken || "").trim();
      if (!token) {
        setScanResult({
          outcome: "invalid",
          title: "Invalid Ticket",
          message: "Please enter or scan a valid ticket QR code.",
          ticket: null,
        });
        return;
      }

      setSubmitting(true);
      isProcessingRef.current = true;

      try {
        const payload = { token };
        const activeEventId = selectedEventIdRef.current;
        if (activeEventId) {
          payload.event = Number(activeEventId);
        }

        const response = await apiFetch(CHECK_IN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        let data = {};
        try {
          data = await response.json();
        } catch {
          data = {};
        }

        let outcomeResult;
        if (response.ok && data.status === "checked_in") {
          outcomeResult = {
            outcome: "success",
            title: "Check-In Successful",
            message: data.detail || "Attendee checked in.",
            checkedInAt: data.checked_in_at,
            ticket: data.ticket || null,
          };
        } else if (
          response.status === 409 ||
          data.status === "already_checked_in"
        ) {
          outcomeResult = {
            outcome: "already_checked_in",
            title: "Already Checked In",
            message:
              data.detail || "This ticket has already been checked in.",
            checkedInAt: data.checked_in_at,
            ticket: data.ticket || null,
          };
        } else if (response.status === 403) {
          outcomeResult = {
            outcome: "invalid",
            title: "Not Authorized",
            message:
              data.detail ||
              "Only the organizer who owns this event can check in tickets.",
            ticket: null,
          };
        } else {
          outcomeResult = {
            outcome: "invalid",
            title: "Invalid Ticket",
            message:
              data.detail ||
              "This QR code is not a valid ticket for check-in.",
            ticket: null,
          };
        }

        setScanResult(outcomeResult);
        setRecentScans((prev) => [
          {
            id: `${Date.now()}-${Math.random()}`,
            ...outcomeResult,
            scannedAt: new Date().toISOString(),
          },
          ...prev.slice(0, 9),
        ]);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setSessionExpiredNotice();
          clearAuthTokens();
          navigate("/");
          return;
        }
        setScanResult({
          outcome: "invalid",
          title: "Check-In Error",
          message: getErrorMessage(err),
          ticket: null,
        });
      } finally {
        setSubmitting(false);
        isProcessingRef.current = false;
      }
    },
    [navigate]
  );

  async function startCamera() {
    setCameraError("");

    if (!isHttpsOrLocal || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        "Camera access requires HTTPS in deployed environments (or localhost in development)."
      );
      return;
    }

    await stopCamera();
    setCameraStarting(true);

    try {
      const scanner = new Html5Qrcode(SCANNER_REGION_ID);
      scannerRef.current = scanner;

      await scanner.start(
        { facingMode: "environment" },
        {
          fps: 10,
          qrbox: { width: 240, height: 240 },
        },
        (decodedText) => {
          const now = Date.now();
          if (isProcessingRef.current) return;
          if (
            lastScanRef.current.token === decodedText &&
            now - lastScanRef.current.timestamp < 2500
          ) {
            return;
          }

          lastScanRef.current = { token: decodedText, timestamp: now };
          submitTokenForCheckIn(decodedText);
        },
        () => {
          // Ignore per-frame decode misses while aiming camera
        }
      );

      setCameraActive(true);
    } catch (err) {
      scannerRef.current = null;
      setCameraActive(false);
      setCameraError(
        err?.message ||
          "Could not access the camera. Please grant camera permission or use manual token entry."
      );
    } finally {
      setCameraStarting(false);
    }
  }

  function handleManualSubmit(e) {
    e.preventDefault();
    submitTokenForCheckIn(manualToken);
  }

  return (
    <div className="page-transition">
      <Navbar />

      <main className="events-page scanner-page">
        <header className="events-header">
          <div>
            <p className="eyebrow">ORGANIZER CHECK-IN</p>
            <h1>QR Ticket Scanner</h1>
            <p className="events-subtitle">
              Scan attendee QR tickets at the entrance. Only the event organizer
              can check in tickets.
            </p>
          </div>

          <div className="events-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => navigate("/my-events")}
            >
              ← Back to My Events
            </button>
          </div>
        </header>

        {!isHttpsOrLocal && (
          <div className="error-message error-banner" role="alert">
            <span>
              Camera access requires HTTPS in deployed applications. Open this
              site over HTTPS to enable live QR scanning, or enter the ticket
              token manually below.
            </span>
          </div>
        )}

        <section className="scanner-layout">
          <div className="scanner-card">
            <div className="scanner-controls-row">
              <div className="scanner-event-select-group">
                <label htmlFor="scanner-event-select">Event Scope</label>
                <select
                  id="scanner-event-select"
                  value={selectedEventId}
                  onChange={(e) => setSelectedEventId(e.target.value)}
                >
                  <option value="">All My Events</option>
                  {myEvents.map((ev) => (
                    <option key={ev.id} value={String(ev.id)}>
                      {ev.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="scanner-camera-buttons">
                {!cameraActive ? (
                  <button
                    type="button"
                    className="header-cta-button"
                    onClick={startCamera}
                    disabled={cameraStarting}
                  >
                    {cameraStarting ? "Starting Camera..." : "Start Camera"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={stopCamera}
                  >
                    Stop Camera
                  </button>
                )}
              </div>
            </div>

            {cameraError && (
              <div className="error-message error-banner" role="alert">
                <span>{cameraError}</span>
              </div>
            )}

            <div className="scanner-viewport-wrap">
              <div
                id={SCANNER_REGION_ID}
                className={`scanner-viewport ${cameraActive ? "is-active" : ""}`}
              />
              {!cameraActive && !cameraStarting && (
                <p className="scanner-placeholder-text">
                  Click &ldquo;Start Camera&rdquo; to scan an attendee&rsquo;s QR
                  ticket.
                </p>
              )}
            </div>

            <form className="scanner-manual-form" onSubmit={handleManualSubmit}>
              <label htmlFor="manual-ticket-token">
                Manual Ticket Token Fallback
              </label>
              <div className="scanner-manual-row">
                <input
                  id="manual-ticket-token"
                  type="text"
                  placeholder="Paste or type ticket token..."
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  disabled={submitting}
                />
                <button
                  type="submit"
                  className="header-cta-button"
                  disabled={submitting || !manualToken.trim()}
                >
                  {submitting ? "Checking..." : "Check In"}
                </button>
              </div>
            </form>
          </div>

          <div className="scanner-feedback-column">
            {scanResult ? (
              <section
                className={`scanner-result-card is-${scanResult.outcome}`}
                role="status"
                aria-live="polite"
              >
                <div className="scanner-result-header">
                  <span className="scanner-result-badge">
                    {scanResult.outcome === "success"
                      ? "VALID"
                      : scanResult.outcome === "already_checked_in"
                        ? "DUPLICATE"
                        : "REJECTED"}
                  </span>
                  <h2>{scanResult.title}</h2>
                </div>

                <p className="scanner-result-message">{scanResult.message}</p>

                {scanResult.ticket && (
                  <dl className="scanner-ticket-meta">
                    <div>
                      <dt>Attendee</dt>
                      <dd>{scanResult.ticket.attendee_username}</dd>
                    </div>
                    <div>
                      <dt>Event</dt>
                      <dd>{scanResult.ticket.event_title}</dd>
                    </div>
                    {scanResult.checkedInAt && (
                      <div>
                        <dt>Checked In At</dt>
                        <dd>{formatCheckInTime(scanResult.checkedInAt)}</dd>
                      </div>
                    )}
                  </dl>
                )}

                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setScanResult(null);
                    setManualToken("");
                    lastScanRef.current = { token: "", timestamp: 0 };
                  }}
                >
                  Clear &amp; Scan Next
                </button>
              </section>
            ) : (
              <section className="scanner-result-card is-idle">
                <h2>Ready to Scan</h2>
                <p className="scanner-result-message">
                  Point the camera at an attendee&rsquo;s QR code or enter a
                  ticket token manually to verify and check them in.
                </p>
              </section>
            )}

            {recentScans.length > 0 && (
              <section className="scanner-history-card">
                <h3>Recent Scans</h3>
                <ul className="scanner-history-list">
                  {recentScans.map((item) => (
                    <li
                      key={item.id}
                      className={`scanner-history-item is-${item.outcome}`}
                    >
                      <strong>{item.title}</strong>
                      <span>
                        {item.ticket
                          ? `${item.ticket.attendee_username} · ${item.ticket.event_title}`
                          : item.message}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

export default Scanner;
