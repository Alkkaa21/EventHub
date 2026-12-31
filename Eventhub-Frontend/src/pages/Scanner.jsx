import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Html5Qrcode } from "html5-qrcode";
import Navbar from "../components/Navbar";
import { API_BASE, apiFetch, clearAuthTokens } from "../api";
import { ApiError, getErrorMessage, setSessionExpiredNotice } from "../errors";

const MY_EVENTS_URL = `${API_BASE}/events/my-events/`;
const CHECK_IN_URL = `${API_BASE}/events/tickets/check-in/`;
const SCANNER_REGION_ID = "eventhub-qr-reader";

function getCameraErrorMessage(err) {
  const name = err?.name || "";
  const message =
    typeof err === "string" ? err : err?.message || err?.toString?.() || "";
  const normalized = `${name} ${message}`.toLowerCase();

  if (
    normalized.includes("notallowederror") ||
    normalized.includes("permissiondeniederror") ||
    normalized.includes("permission denied") ||
    normalized.includes("permission dismissed")
  ) {
    return "Camera permission was denied. Please allow camera access in your browser settings and try again, or use manual token entry below.";
  }

  if (
    normalized.includes("notfounderror") ||
    normalized.includes("devicesnotfounderror") ||
    normalized.includes("requested device not found") ||
    normalized.includes("no camera")
  ) {
    return "No camera was found on this device. Please connect a camera or use manual token entry below.";
  }

  if (
    normalized.includes("notreadableerror") ||
    normalized.includes("trackstarterror") ||
    normalized.includes("could not start video source")
  ) {
    return "Camera is unavailable or currently in use by another app. Close other apps using the camera and try again.";
  }

  if (
    normalized.includes("overconstrainederror") ||
    normalized.includes("constraint")
  ) {
    return "The requested camera mode is not supported by this device. Please try again or use manual token entry below.";
  }

  if (
    normalized.includes("securityerror") ||
    normalized.includes("not supported") ||
    normalized.includes("https")
  ) {
    return "Camera access requires HTTPS in deployed environments (or localhost in development).";
  }

  return (
    message ||
    "Could not start the camera scanner. Please check your browser permissions or use manual token entry below."
  );
}

function getQrBoxSize(viewfinderWidth, viewfinderHeight) {
  const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
  const size = Math.floor(Math.max(50, Math.min(250, minEdge * 0.7)));
  return { width: size, height: size };
}

function ensureInlineVideoAttributes() {
  const container = document.getElementById(SCANNER_REGION_ID);
  const video = container?.querySelector("video");
  if (!video) return false;

  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("autoplay", "true");
  video.setAttribute("muted", "true");
  video.setAttribute("playsinline", "true");
  video.setAttribute("webkit-playsinline", "true");

  if (video.paused && video.srcObject) {
    video.play().catch(() => {
      // Browser may block autoplay if user gesture expired; handled by start error UI
    });
  }

  return Boolean(video.srcObject);
}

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
  const mountedRef = useRef(true);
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

    if (scanner) {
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
    }

    // Ensure any lingering video tracks are stopped so the camera indicator turns off
    const container = document.getElementById(SCANNER_REGION_ID);
    const video = container?.querySelector("video");
    const stream = video?.srcObject;
    if (stream && typeof stream.getTracks === "function") {
      stream.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    }

    if (mountedRef.current) {
      setCameraActive(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  const submitTokenForCheckIn = useCallback(
    async (rawToken) => {
      if (isProcessingRef.current) return;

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
        } else if (data.status === "wrong_event") {
          outcomeResult = {
            outcome: "invalid",
            title: "Wrong Event",
            message:
              data.detail || "This ticket does not belong to the selected event.",
            ticket: null,
          };
        } else if (
          data.status === "cancelled" ||
          (data.detail || "").toLowerCase().includes("cancelled")
        ) {
          outcomeResult = {
            outcome: "invalid",
            title: "Cancelled Ticket",
            message:
              data.detail ||
              "This ticket has been cancelled and is no longer valid.",
            ticket: null,
          };
        } else if (
          data.status === "unpaid" ||
          (data.detail || "").toLowerCase().includes("unpaid") ||
          (data.detail || "").toLowerCase().includes("payment")
        ) {
          outcomeResult = {
            outcome: "invalid",
            title: "Unpaid Ticket",
            message:
              data.detail ||
              "Payment has not been completed for this ticket.",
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

        if (outcomeResult.outcome === "success") {
          await stopCamera();
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setSessionExpiredNotice();
          clearAuthTokens();
          navigate("/login");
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
    [navigate, stopCamera]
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
    if (!mountedRef.current) return;

    setScanResult((prev) => (prev?.outcome === "success" ? null : prev));
    lastScanRef.current = { token: "", timestamp: 0 };
    setCameraStarting(true);

    try {
      const container = document.getElementById(SCANNER_REGION_ID);
      if (!container) {
        throw new Error("Scanner container is not ready. Please try again.");
      }

      const scanner = new Html5Qrcode(SCANNER_REGION_ID);
      scannerRef.current = scanner;

      const onScanSuccess = (decodedText) => {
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
      };

      const scanConfig = {
        fps: 10,
        qrbox: getQrBoxSize,
      };

      await scanner.start(
        { facingMode: "environment" },
        scanConfig,
        onScanSuccess,
        () => {
          // Ignore per-frame decode misses while aiming camera
        }
      );

      if (!mountedRef.current) {
        await stopCamera();
        return;
      }

      const hasStream = ensureInlineVideoAttributes();
      if (!hasStream) {
        await stopCamera();
        if (mountedRef.current) {
          setCameraError(
            "Camera started without a video feed. Please try again or use manual token entry below."
          );
        }
        return;
      }

      setCameraActive(true);
    } catch (err) {
      await stopCamera();
      if (mountedRef.current) {
        setCameraError(getCameraErrorMessage(err));
      }
    } finally {
      if (mountedRef.current) {
        setCameraStarting(false);
      }
    }
  }

  function handleManualSubmit(e) {
    e.preventDefault();
    submitTokenForCheckIn(manualToken);
  }

  function handleScanNextTicket() {
    setScanResult(null);
    setManualToken("");
    lastScanRef.current = { token: "", timestamp: 0 };
    startCamera();
  }

  return (
    <div className="page-transition">
      <Navbar />

      <main className="eh-main">
        <div className="eh-container">
          <header className="eh-page-header">
            <div>
              <p className="eh-eyebrow">Organizer Check-In</p>
              <h1 className="eh-page-title">QR Ticket Scanner</h1>
              <p className="eh-page-subtitle">
                Scan attendee QR tickets at the entrance. Only the event
                organizer can check in tickets.
              </p>
            </div>

            <button
              type="button"
              className="eh-btn eh-btn-secondary eh-btn-sm"
              onClick={() => navigate("/my-events")}
            >
              ← Events I Organize
            </button>
          </header>

          {!isHttpsOrLocal && (
            <div className="eh-alert is-warning" role="alert">
              <span>
                Camera access requires HTTPS in deployed applications. Open this
                site over HTTPS to enable live QR scanning, or enter the ticket
                token manually below.
              </span>
            </div>
          )}

          <section className="eh-scanner-grid">
            <div className="eh-scanner-panel">
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "flex-end",
                  justifyContent: "space-between",
                  gap: "12px",
                }}
              >
                <div className="eh-field" style={{ flex: "1 1 220px" }}>
                  <label htmlFor="scanner-event-select">Event Scope</label>
                  <select
                    id="scanner-event-select"
                    className="eh-select"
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

                {!cameraActive ? (
                  <button
                    type="button"
                    className="eh-btn eh-btn-primary"
                    onClick={startCamera}
                    disabled={cameraStarting}
                  >
                    {cameraStarting ? "Starting Camera..." : "Start Camera"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="eh-btn eh-btn-secondary"
                    onClick={stopCamera}
                  >
                    Stop Camera
                  </button>
                )}
              </div>

              {cameraError && (
                <div
                  className="eh-alert is-error"
                  role="alert"
                  style={{ marginTop: "14px", marginBottom: 0 }}
                >
                  <span>{cameraError}</span>
                </div>
              )}

              <div className="eh-scanner-viewport">
                <div
                  id={SCANNER_REGION_ID}
                  className="eh-scanner-region"
                />
                {!cameraActive &&
                  !cameraStarting &&
                  (scanResult?.outcome === "success" ? (
                    <div
                      className="eh-scanner-success"
                      role="status"
                      aria-live="polite"
                    >
                      <div
                        className="eh-scanner-success-icon"
                        aria-hidden="true"
                      >
                        <svg
                          width="28"
                          height="28"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      </div>
                      <h2 className="eh-scanner-success-title">
                        Check-in Successful!
                      </h2>
                      <p className="eh-scanner-success-text">
                        Ticket verified. Attendee checked in.
                      </p>
                      <button
                        type="button"
                        className="eh-btn eh-btn-primary"
                        onClick={handleScanNextTicket}
                        disabled={cameraStarting}
                      >
                        Scan Next Ticket
                      </button>
                    </div>
                  ) : (
                    <p className="eh-scanner-placeholder">
                      Click &ldquo;Start Camera&rdquo; to scan an attendee&rsquo;s
                      QR ticket.
                    </p>
                  ))}
              </div>

              <form className="eh-form" onSubmit={handleManualSubmit}>
                <div className="eh-field">
                  <label htmlFor="manual-ticket-token">
                    Manual Ticket Token Fallback
                  </label>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <input
                      id="manual-ticket-token"
                      type="text"
                      className="eh-input"
                      style={{ flex: "1 1 220px" }}
                      placeholder="Paste or type ticket token..."
                      value={manualToken}
                      onChange={(e) => setManualToken(e.target.value)}
                      disabled={submitting}
                    />
                    <button
                      type="submit"
                      className="eh-btn eh-btn-dark"
                      disabled={submitting || !manualToken.trim()}
                    >
                      {submitting ? "Checking..." : "Check In"}
                    </button>
                  </div>
                </div>
              </form>
            </div>

            <div>
              {scanResult ? (
                <section
                  className={`eh-scanner-result is-${scanResult.outcome}`}
                  role="status"
                  aria-live="polite"
                >
                  <p className="eh-eyebrow">
                    {scanResult.outcome === "success"
                      ? "Valid Ticket"
                      : scanResult.outcome === "already_checked_in"
                        ? "Duplicate Scan"
                        : "Rejected"}
                  </p>
                  <h2
                    className="eh-page-title"
                    style={{ fontSize: "1.9rem", marginBottom: "8px" }}
                  >
                    {scanResult.title}
                  </h2>
                  <p style={{ margin: "0 0 16px" }}>{scanResult.message}</p>

                  {scanResult.ticket && (
                    <div
                      style={{
                        padding: "12px",
                        border: "1px solid var(--color-border)",
                        borderRadius: "4px",
                        background: "var(--color-white)",
                        marginBottom: "16px",
                        fontSize: "0.9rem",
                      }}
                    >
                      <p style={{ margin: "0 0 4px" }}>
                        <strong>Attendee:</strong>{" "}
                        {scanResult.ticket.attendee_username}
                      </p>
                      <p style={{ margin: "0 0 4px" }}>
                        <strong>Event:</strong> {scanResult.ticket.event_title}
                      </p>
                      {scanResult.checkedInAt && (
                        <p style={{ margin: 0 }}>
                          <strong>Checked In At:</strong>{" "}
                          {formatCheckInTime(scanResult.checkedInAt)}
                        </p>
                      )}
                    </div>
                  )}

                  {scanResult.outcome === "success" ? (
                    <button
                      type="button"
                      className="eh-btn eh-btn-primary eh-btn-sm"
                      onClick={handleScanNextTicket}
                      disabled={cameraStarting}
                    >
                      Scan Next Ticket
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="eh-btn eh-btn-secondary eh-btn-sm"
                      onClick={() => {
                        setScanResult(null);
                        setManualToken("");
                        lastScanRef.current = { token: "", timestamp: 0 };
                      }}
                    >
                      Clear &amp; Scan Next
                    </button>
                  )}
                </section>
              ) : (
                <section className="eh-scanner-result">
                  <p className="eh-eyebrow">Status</p>
                  <h2
                    className="eh-page-title"
                    style={{ fontSize: "1.8rem", marginBottom: "8px" }}
                  >
                    Ready to Scan
                  </h2>
                  <p style={{ margin: 0, color: "var(--color-muted)" }}>
                    Point the camera at an attendee&rsquo;s QR code or enter a
                    ticket token manually to verify and check them in.
                  </p>
                </section>
              )}

              {recentScans.length > 0 && (
                <section className="eh-scanner-history">
                  <h3 style={{ margin: 0, fontSize: "1rem" }}>Recent Scans</h3>
                  <ul className="eh-scanner-history-list">
                    {recentScans.map((item) => (
                      <li
                        key={item.id}
                        className={`eh-scanner-history-item is-${item.outcome}`}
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
        </div>
      </main>
    </div>
  );
}

export default Scanner;
