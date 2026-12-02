import { apiFetch } from "../api";
import { throwIfNotOk, getErrorMessage } from "../errors";
import { useState, useEffect } from "react";
import { useNavigate, useParams, useLocation } from "react-router-dom";
import Navbar from "../components/Navbar";

const CREATE_API_URL = "http://127.0.0.1:8000/events/create/";

function CreateEvent() {
  const navigate = useNavigate();
  const { id } = useParams();
  const location = useLocation();
  const isEditing = Boolean(id);

  const [formData, setFormData] = useState({
    title: "",
    description: "",
    date: "",
    time: "",
    venue: "",
    capacity: "",
    price: "0",
  });

  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isFetching, setIsFetching] = useState(isEditing);
  const [success, setSuccess] = useState("");

  useEffect(() => {
    if (!isEditing) return;

    // If event object was passed in location.state, prefill immediately
    if (location.state && location.state.event) {
      const ev = location.state.event;
      setFormData({
        title: ev.title || "",
        description: ev.description || "",
        date: ev.date || "",
        time: ev.time ? ev.time.substring(0, 5) : "",
        venue: ev.venue || "",
        capacity: ev.capacity !== undefined ? String(ev.capacity) : "",
        price: ev.price !== undefined ? String(ev.price) : "0",
      });
      setIsFetching(false);
      return;
    }

    // Otherwise, fetch event details from backend
    async function fetchEvent() {
      setIsFetching(true);
      setError("");
      try {
        const response = await apiFetch(`http://127.0.0.1:8000/events/${id}/`);
        await throwIfNotOk(response);
        const data = await response.json();
        setFormData({
          title: data.title || "",
          description: data.description || "",
          date: data.date || "",
          time: data.time ? data.time.substring(0, 5) : "",
          venue: data.venue || "",
          capacity: data.capacity !== undefined ? String(data.capacity) : "",
          price: data.price !== undefined ? String(data.price) : "0",
        });
      } catch (err) {
        setError(getErrorMessage(err));
      } finally {
        setIsFetching(false);
      }
    }

    fetchEvent();
  }, [id, isEditing, location.state]);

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

    if (!localStorage.getItem("refresh")) {
      setError(`Please log in before ${isEditing ? "editing" : "creating"} an event.`);
      return;
    }

    setIsLoading(true);

    try {
      const url = isEditing
        ? `http://127.0.0.1:8000/events/${id}/`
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
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="page-transition">
      <Navbar />
      <main className="form-page-centered">
        <section className="create-event-card">
          <button
            type="button"
            className="secondary-button"
            onClick={() => navigate("/events")}
          >
            ← Back to events
          </button>

          <h1>{isEditing ? "Edit Event" : "Create an event"}</h1>
          <p className="create-event-subtitle">
            {isEditing
              ? "Update the details for your event below."
              : "Share an experience with the EventHub community."}
          </p>

          {isFetching ? (
            <p className="status-text">Loading event details...</p>
          ) : (
            <form onSubmit={handleSubmit}>
              <div>
                <label htmlFor="title">Event title</label>
                <input
                  id="title"
                  name="title"
                  value={formData.title}
                  onChange={handleChange}
                  maxLength={200}
                  required
                />
              </div>

              <div>
                <label htmlFor="description">Description</label>
                <textarea
                  id="description"
                  name="description"
                  value={formData.description}
                  onChange={handleChange}
                  rows={4}
                  required
                />
              </div>

              <div className="create-event-row">
                <div>
                  <label htmlFor="date">Date</label>
                  <input
                    id="date"
                    name="date"
                    type="date"
                    value={formData.date}
                    onChange={handleChange}
                    required
                  />
                </div>

                <div>
                  <label htmlFor="time">Time</label>
                  <input
                    id="time"
                    name="time"
                    type="time"
                    value={formData.time}
                    onChange={handleChange}
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="venue">Venue</label>
                <input
                  id="venue"
                  name="venue"
                  value={formData.venue}
                  onChange={handleChange}
                  maxLength={255}
                  required
                />
              </div>

              <div className="create-event-row">
                <div>
                  <label htmlFor="capacity">Capacity</label>
                  <input
                    id="capacity"
                    name="capacity"
                    type="number"
                    min="1"
                    step="1"
                    value={formData.capacity}
                    onChange={handleChange}
                    required
                  />
                </div>

                <div>
                  <label htmlFor="price">Ticket price (₹)</label>
                  <input
                    id="price"
                    name="price"
                    type="number"
                    min="0"
                    step="0.01"
                    value={formData.price}
                    onChange={handleChange}
                    required
                  />
                </div>
              </div>

              {error && (
                <p className="create-event-error" role="alert">
                  {error}
                </p>
              )}

              {success && (
                <p className="create-event-success" role="status">
                  {success}
                </p>
              )}

              <button
                type="submit"
                className="register-button"
                disabled={isLoading}
              >
                {isLoading
                  ? isEditing
                    ? "Saving changes..."
                    : "Creating event..."
                  : isEditing
                  ? "Save Changes"
                  : "Create event"}
              </button>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}

export default CreateEvent;
