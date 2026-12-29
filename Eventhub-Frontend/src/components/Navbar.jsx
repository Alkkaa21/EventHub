import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  API_BASE,
  apiFetch,
  clearAuthTokens,
  getAccessToken,
  getRefreshToken,
} from "../api";

const MY_EVENTS_URL = `${API_BASE}/events/my-events/`;

function Navbar({ minimal = false }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [hasOrganizedEvents, setHasOrganizedEvents] = useState(false);
  const accountRef = useRef(null);

  const navigate = useNavigate();
  const location = useLocation();

  const isAuthenticated = Boolean(getRefreshToken() || getAccessToken());

  useEffect(() => {
    if (!isAuthenticated || minimal) return;

    const controller = new AbortController();
    async function checkOrganizerStatus() {
      try {
        const response = await apiFetch(MY_EVENTS_URL, {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const data = await response.json();
        const items = Array.isArray(data) ? data : data.results || [];
        setHasOrganizedEvents(items.length > 0);
      } catch {
        // Non-fatal: keep scanner hidden if check fails
      }
    }

    checkOrganizerStatus();
    return () => controller.abort();
  }, [isAuthenticated, minimal]);

  useEffect(() => {
    function handleOutsideClick(event) {
      if (accountRef.current && !accountRef.current.contains(event.target)) {
        setAccountOpen(false);
      }
    }

    function handleEscape(event) {
      if (event.key === "Escape") {
        setAccountOpen(false);
        setMenuOpen(false);
      }
    }

    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  function goTo(path) {
    setMenuOpen(false);
    setAccountOpen(false);
    navigate(path);
  }

  function handleLogout() {
    setMenuOpen(false);
    setAccountOpen(false);
    clearAuthTokens();
    navigate("/");
  }

  const isTicketsActive =
    location.pathname === "/my-tickets" ||
    location.pathname === "/my-registrations";
  const isOrganizeActive =
    location.pathname === "/my-events" || location.pathname === "/dashboard";
  const isScannerActive = location.pathname.startsWith("/check-in");

  return (
    <header className="eh-nav">
      <div className="eh-nav-inner">
        <button
          type="button"
          className="eh-nav-brand"
          onClick={() => goTo("/")}
        >
          EventHub
        </button>

        {!minimal && (
          <>
            <button
              type="button"
              className="eh-nav-toggle"
              aria-expanded={menuOpen}
              aria-controls="eh-primary-nav"
              aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {menuOpen ? "Close" : "Menu"}
            </button>

            <nav
              id="eh-primary-nav"
              className={`eh-nav-menu ${menuOpen ? "is-open" : ""}`}
              aria-label="Primary navigation"
            >
              <div className="eh-nav-links">
                <button
                  type="button"
                  className={`eh-nav-link ${
                    location.pathname === "/events" ? "is-active" : ""
                  }`}
                  onClick={() => goTo("/events")}
                >
                  Explore
                </button>

                <button
                  type="button"
                  className={`eh-nav-link ${
                    location.pathname === "/create-event" ? "is-active" : ""
                  }`}
                  onClick={() => goTo("/create-event")}
                >
                  Host an Event
                </button>
              </div>

              <div className="eh-nav-actions">
                {isAuthenticated ? (
                  <>
                    <div className="eh-account-menu" ref={accountRef}>
                      <button
                        type="button"
                        className="eh-account-trigger"
                        aria-expanded={accountOpen}
                        aria-haspopup="menu"
                        onClick={() => setAccountOpen((prev) => !prev)}
                      >
                        <span>My EventHub</span>
                        <span aria-hidden="true">{accountOpen ? "−" : "+"}</span>
                      </button>

                      {accountOpen && (
                        <div className="eh-account-dropdown" role="menu">
                          <span className="eh-dropdown-section-label">
                            My EventHub
                          </span>
                          <button
                            type="button"
                            role="menuitem"
                            className={`eh-dropdown-item ${
                              isTicketsActive ? "is-active" : ""
                            }`}
                            onClick={() => goTo("/my-tickets")}
                          >
                            My Registrations &amp; Tickets
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            className={`eh-dropdown-item ${
                              isOrganizeActive ? "is-active" : ""
                            }`}
                            onClick={() => goTo("/my-events")}
                          >
                            Events I Organize
                          </button>

                          {hasOrganizedEvents && (
                            <button
                              type="button"
                              role="menuitem"
                              className={`eh-dropdown-item ${
                                isScannerActive ? "is-active" : ""
                              }`}
                              onClick={() => goTo("/check-in")}
                            >
                              Check-in Scanner
                            </button>
                          )}

                          <div className="eh-dropdown-divider" />

                          <button
                            type="button"
                            role="menuitem"
                            className="eh-dropdown-item is-logout"
                            onClick={handleLogout}
                          >
                            Logout
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="eh-nav-mobile-account">
                      <span className="eh-dropdown-section-label">
                        My EventHub
                      </span>
                      <button
                        type="button"
                        className={`eh-nav-link ${
                          isTicketsActive ? "is-active" : ""
                        }`}
                        onClick={() => goTo("/my-tickets")}
                      >
                        My Registrations &amp; Tickets
                      </button>
                      <button
                        type="button"
                        className={`eh-nav-link ${
                          isOrganizeActive ? "is-active" : ""
                        }`}
                        onClick={() => goTo("/my-events")}
                      >
                        Events I Organize
                      </button>
                      {hasOrganizedEvents && (
                        <button
                          type="button"
                          className={`eh-nav-link ${
                            isScannerActive ? "is-active" : ""
                          }`}
                          onClick={() => goTo("/check-in")}
                        >
                          Check-in Scanner
                        </button>
                      )}
                      <button
                        type="button"
                        className="eh-btn eh-btn-secondary eh-btn-sm"
                        onClick={handleLogout}
                      >
                        Logout
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="eh-btn eh-btn-secondary eh-btn-sm"
                      onClick={() => goTo("/login")}
                    >
                      Login
                    </button>
                    <button
                      type="button"
                      className="eh-btn eh-btn-primary eh-btn-sm"
                      onClick={() => goTo("/register")}
                    >
                      Sign Up
                    </button>
                  </>
                )}
              </div>
            </nav>
          </>
        )}
      </div>
    </header>
  );
}

export default Navbar;
