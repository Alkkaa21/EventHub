import { API_BASE, apiFetch, clearAuthTokens, getRefreshToken } from "../api";
import {
  throwIfNotOk,
  getErrorMessage,
  ApiError,
  setSessionExpiredNotice,
} from "../errors";
import { useState, useEffect } from "react";
import { useNavigate, useParams, useLocation } from "react-router-dom";
import Navbar from "../components/Navbar";

const CREATE_API_URL = `${API_BASE}/events/create/`;

function eventToFormData(ev) {
  if (!ev) {
    return {
      title: "",
      description: "",
      date: "",
      time: "",
      venue: "",
      capacity: "",
      price: "0",
      image_url: "",
    };
  }
  return {
    title: ev.title || "",
    description: ev.description || "",
    date: ev.date || "",
    time: ev.time ? ev.time.substring(0, 5) : "",
    venue: ev.venue || "",
    capacity: ev.capacity !== undefined ? String(ev.capacity) : "",
    price: ev.price !== undefined ? String(ev.price) : "0",
    image_url: ev.image_url || "",
  };
}

function CreateEvent() {
  const navigate = useNavigate();
  const { id } = useParams();
  const location = useLocation();
  const isEditing = Boolean(id);
  const prefilledEvent = isEditing ? location.state?.event || null : null;

  const [formData, setFormData] = useState(() =>
    eventToFormData(prefilledEvent)
  );

  const [error, setError] = useState("");
  const [fetchError, setFetchError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [loadedKey, setLoadedKey] = useState(
    !isEditing || prefilledEvent ? 0 : -1
  );
  const [retryKey, setRetryKey] = useState(0);
  const [success, setSuccess] = useState("");
  const [previewImgError, setPreviewImgError] = useState("");

  const isFetching = isEditing && !prefilledEvent && loadedKey !== retryKey;

  const trimmedImageUrl = formData.image_url.trim();
  const showPreviewImage =
    Boolean(trimmedImageUrl) && previewImgError !== trimmedImageUrl;

  function formatPreviewDate(dateString) {
    if (!dateString) return "DATE TBA";
    const parsed = new Date(`${dateString}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return dateString;
    return parsed
      .toLocaleDateString("en-IN", { day: "2-digit", month: "short" })
      .toUpperCase();
  }

  function formatPreviewFullDate(dateString) {
    if (!dateString) return "Select a date";
    const parsed = new Date(`${dateString}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return dateString;
    return parsed.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }

  function formatPreviewTime(timeString) {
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

  function formatPreviewPrice(rawPrice) {
    const amount = Number(rawPrice);
    if (!Number.isFinite(amount) || amount === 0) return "Free";
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2,
    }).format(amount);
  }

  const previewCapacity = Number(formData.capacity);
  const previewSpotsLabel =
    Number.isInteger(previewCapacity) && previewCapacity > 0
      ? `${previewCapacity} spots`
      : "Capacity TBA";

  useEffect(() => {
    if (!isEditing || prefilledEvent) return;

    const controller = new AbortController();

    async function fetchEvent() {
      try {
        const response = await apiFetch(`${API_BASE}/events/${id}/`, {
          signal: controller.signal,
        });
        await throwIfNotOk(response);
        const data = await response.json();
        setFetchError("");
        setFormData(eventToFormData(data));
      } catch (err) {
        if (err.name === "AbortError") return;
        setFetchError(getErrorMessage(err));
      } finally {
        if (!controller.signal.aborted) {
          setLoadedKey(retryKey);
        }
      }
    }

    fetchEvent();

    return () => controller.abort();
  }, [id, isEditing, prefilledEvent, retryKey]);

  function handleChange(event) {
    const { name, value } = event.target;

    setFormData((previousData) => ({
      ...previousData,
      [name]: value,
    }));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setSuccess("");

    const capacity = Number(formData.capacity);
    const price = Number(formData.price);

    if (!Number.isInteger(capacity) || capacity <= 0) {
      setError("Capacity must be a positive whole number.");
      return;
    }

    if (!Number.isFinite(price) || price < 0) {
      setError("Price cannot be negative.");
      return;
    }

    if (!getRefreshToken()) {
      setError(`Please log in before ${isEditing ? "editing" : "creating"} an event.`);
      return;
    }

    setIsLoading(true);

    try {
      const url = isEditing
        ? `${API_BASE}/events/${id}/`
        : CREATE_API_URL;
      const method = isEditing ? "PATCH" : "POST";

      const response = await apiFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...formData,
          capacity,
          price: price.toFixed(2),
        }),
      });
      await throwIfNotOk(response);

      setSuccess(isEditing ? "Event updated successfully!" : "Event created successfully!");
      setTimeout(() => navigate("/events"), 1000);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSessionExpiredNotice();
        clearAuthTokens();
        navigate("/login");
        return;
      }
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="page-transition">
      <Navbar />
      <main className="eh-main">
        <div className="eh-container">
          <header className="eh-page-header">
            <div>
              <p className="eh-eyebrow">
                {isEditing ? "Edit Event" : "Publish Event"}
              </p>
              <h1 className="eh-page-title">
                {isEditing ? "Refine your event." : "Bring your event to life."}
              </h1>
              <p className="eh-page-subtitle">
                {isEditing
                  ? "Update your event details below. Changes appear immediately on EventHub."
                  : "Create an event and make it discoverable on EventHub."}
              </p>
            </div>

            <button
              type="button"
              className="eh-btn eh-btn-secondary eh-btn-sm"
              onClick={() => navigate("/events")}
            >
              ← Back to Explore
            </button>
          </header>

          {isFetching ? (
            <div className="eh-empty-state" aria-live="polite">
              <p>Loading event details...</p>
            </div>
          ) : fetchError ? (
            <div className="eh-alert is-error" role="alert">
              <span>{fetchError}</span>
              <button
                type="button"
                className="eh-btn eh-btn-secondary eh-btn-sm"
                onClick={() => setRetryKey((k) => k + 1)}
              >
                Try Again
              </button>
            </div>
          ) : (
            <div className="eh-publish-grid">
              <form className="eh-publish-sections" onSubmit={handleSubmit}>
                {/* Section 1: Basic Information */}
                <section
                  className="eh-form-section"
                  aria-labelledby="section-basic-title"
                >
                  <div className="eh-form-section-head">
                    <span className="eh-form-section-num" aria-hidden="true">
                      01
                    </span>
                    <div>
                      <h2
                        id="section-basic-title"
                        className="eh-form-section-title"
                      >
                        Basic Information
                      </h2>
                      <p className="eh-form-section-desc">
                        Give attendees a clear title, overview, and optional
                        cover image.
                      </p>
                    </div>
                  </div>

                  <div className="eh-form">
                    <div className="eh-field">
                      <label htmlFor="title">Event title</label>
                      <input
                        id="title"
                        name="title"
                        className="eh-input"
                        placeholder="e.g., Architecture & Urban Design Evening"
                        value={formData.title}
                        onChange={handleChange}
                        maxLength={200}
                        required
                      />
                    </div>

                    <div className="eh-field">
                      <label htmlFor="description">Description</label>
                      <textarea
                        id="description"
                        name="description"
                        className="eh-textarea"
                        placeholder="Share what attendees can expect, who is speaking, and what to bring."
                        value={formData.description}
                        onChange={handleChange}
                        rows={5}
                        required
                      />
                    </div>

                    <div className="eh-field">
                      <label htmlFor="image_url">
                        Cover image URL (optional)
                      </label>
                      <input
                        id="image_url"
                        name="image_url"
                        type="url"
                        className="eh-input"
                        placeholder="https://example.com/event-cover.jpg"
                        value={formData.image_url}
                        onChange={handleChange}
                        maxLength={500}
                      />
                      <p className="eh-field-help">
                        Landscape photos (3:2 ratio) crop cleanest across event
                        cards.
                      </p>
                    </div>
                  </div>
                </section>

                {/* Section 2: Date & Venue */}
                <section
                  className="eh-form-section"
                  aria-labelledby="section-schedule-title"
                >
                  <div className="eh-form-section-head">
                    <span className="eh-form-section-num" aria-hidden="true">
                      02
                    </span>
                    <div>
                      <h2
                        id="section-schedule-title"
                        className="eh-form-section-title"
                      >
                        Date &amp; Venue
                      </h2>
                      <p className="eh-form-section-desc">
                        Tell attendees when to arrive and where the event takes
                        place.
                      </p>
                    </div>
                  </div>

                  <div className="eh-form">
                    <div className="eh-form-row">
                      <div className="eh-field">
                        <label htmlFor="date">Date</label>
                        <input
                          id="date"
                          name="date"
                          type="date"
                          className="eh-input"
                          value={formData.date}
                          onChange={handleChange}
                          required
                        />
                      </div>

                      <div className="eh-field">
                        <label htmlFor="time">Time</label>
                        <input
                          id="time"
                          name="time"
                          type="time"
                          className="eh-input"
                          value={formData.time}
                          onChange={handleChange}
                          required
                        />
                      </div>
                    </div>

                    <div className="eh-field">
                      <label htmlFor="venue">Venue</label>
                      <input
                        id="venue"
                        name="venue"
                        className="eh-input"
                        placeholder="e.g., Main Auditorium, City Arts Centre"
                        value={formData.venue}
                        onChange={handleChange}
                        maxLength={255}
                        required
                      />
                    </div>
                  </div>
                </section>

                {/* Section 3: Capacity & Pricing */}
                <section
                  className="eh-form-section"
                  aria-labelledby="section-capacity-title"
                >
                  <div className="eh-form-section-head">
                    <span className="eh-form-section-num" aria-hidden="true">
                      03
                    </span>
                    <div>
                      <h2
                        id="section-capacity-title"
                        className="eh-form-section-title"
                      >
                        Capacity &amp; Pricing
                      </h2>
                      <p className="eh-form-section-desc">
                        Control how many QR tickets can be issued and set your
                        ticket price.
                      </p>
                    </div>
                  </div>

                  <div className="eh-form-row">
                    <div className="eh-field">
                      <label htmlFor="capacity">Capacity</label>
                      <input
                        id="capacity"
                        name="capacity"
                        type="number"
                        className="eh-input"
                        min="1"
                        step="1"
                        placeholder="e.g., 100"
                        value={formData.capacity}
                        onChange={handleChange}
                        required
                      />
                      <p className="eh-field-help">
                        Registrations stop automatically once full.
                      </p>
                    </div>

                    <div className="eh-field">
                      <label htmlFor="price">Ticket price (₹)</label>
                      <input
                        id="price"
                        name="price"
                        type="number"
                        className="eh-input"
                        min="0"
                        step="0.01"
                        value={formData.price}
                        onChange={handleChange}
                        required
                      />
                      <p className="eh-field-help">
                        Set to 0 for a free event.
                      </p>
                    </div>
                  </div>
                </section>

                {/* Section 4: Submission */}
                <section
                  className="eh-publish-submit-card"
                  aria-labelledby="section-submit-title"
                >
                  <div id="section-submit-title">
                    <p className="eh-eyebrow" style={{ marginBottom: "4px" }}>
                      04 · Submission
                    </p>
                    <p style={{ margin: 0, fontSize: "0.92rem" }}>
                      {isEditing
                        ? "Review your changes before saving."
                        : "Ready to publish? Your event will be live immediately."}
                    </p>
                  </div>

                  {error && (
                    <div
                      className="eh-alert is-error"
                      role="alert"
                      style={{ marginBottom: 0 }}
                    >
                      <span>{error}</span>
                    </div>
                  )}

                  {success && (
                    <div
                      className="eh-alert is-success"
                      role="status"
                      style={{ marginBottom: 0 }}
                    >
                      <span>{success}</span>
                    </div>
                  )}

                  <div className="eh-publish-actions">
                    <button
                      type="button"
                      className="eh-btn eh-btn-secondary"
                      disabled={isLoading}
                      onClick={() => navigate("/events")}
                    >
                      Cancel
                    </button>

                    <button
                      type="submit"
                      className="eh-btn eh-btn-primary eh-btn-lg"
                      disabled={isLoading}
                    >
                      {isLoading
                        ? isEditing
                          ? "Saving changes..."
                          : "Creating event..."
                        : isEditing
                          ? "Save Changes"
                          : "Create Event"}
                    </button>
                  </div>
                </section>
              </form>

              {/* Live Preview Column (uses existing formData only) */}
              <aside
                className="eh-preview-column"
                aria-label="Live event card preview"
              >
                <div className="eh-preview-label">
                  <span>Live Preview</span>
                  <span>Card Layout</span>
                </div>

                <article
                  className="eh-event-card"
                  style={{ cursor: "default" }}
                >
                  <div className="eh-card-media">
                    {showPreviewImage ? (
                      <img
                        src={trimmedImageUrl}
                        alt={formData.title || "Event cover preview"}
                        className="eh-card-img"
                        onError={() => setPreviewImgError(trimmedImageUrl)}
                      />
                    ) : (
                      <div className="eh-card-fallback" aria-hidden="true">
                        <span className="eh-card-fallback-date">
                          {formatPreviewDate(formData.date)}
                        </span>
                        <span className="eh-card-fallback-year">
                          {formData.venue || "Event Venue"}
                        </span>
                      </div>
                    )}
                    {showPreviewImage && (
                      <span className="eh-card-date-stamp">
                        {formatPreviewDate(formData.date)}
                      </span>
                    )}
                  </div>

                  <div className="eh-card-body">
                    <p className="eh-card-date">
                      {formatPreviewFullDate(formData.date)}
                      {formData.time
                        ? ` · ${formatPreviewTime(formData.time)}`
                        : ""}
                    </p>
                    <h3 className="eh-card-title">
                      {formData.title || "Your event title"}
                    </h3>
                    <p className="eh-card-venue">
                      {formData.venue || "Venue location"}
                    </p>
                    <div className="eh-card-footer">
                      <div className="eh-card-price-block">
                        <strong>{formatPreviewPrice(formData.price)}</strong>
                        <span>{previewSpotsLabel}</span>
                      </div>
                      <span className="eh-btn eh-btn-primary eh-btn-sm">
                        Register
                      </span>
                    </div>
                  </div>
                </article>

                <p className="eh-preview-note">
                  This preview updates automatically from your form fields to
                  show how your event card will appear in Explore.
                </p>
              </aside>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

export default CreateEvent;
