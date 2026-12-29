import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { clearAuthTokens } from "../api";

function Navbar({ minimal = false }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  function goTo(path) {
    setMenuOpen(false);
    navigate(path);
  }

  function handleLogout() {
    setMenuOpen(false);
    clearAuthTokens();
    navigate("/");
  }

  const navItems = [
    { label: "Discover", path: "/events" },
    { label: "Dashboard", path: "/dashboard" },
    { label: "My Events", path: "/my-events" },
    { label: "Check-In", path: "/check-in" },
    { label: "My Registrations", path: "/my-registrations" },
    { label: "My Tickets", path: "/my-tickets" },
  ];

  return (
    <header className="navbar">
      <div className="navbar-inner">
        <button
          type="button"
          className="navbar-brand"
          onClick={() => goTo(minimal ? "/" : "/events")}
        >
          <span className="navbar-brand-mark" aria-hidden="true">
            E
          </span>
          <span className="navbar-brand-name">EventHub</span>
        </button>

        {!minimal && (
          <>
            <button
              type="button"
              className="navbar-toggle"
              aria-expanded={menuOpen}
              aria-controls="primary-navigation"
              aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {menuOpen ? (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              ) : (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </svg>
              )}
            </button>

            <nav
              id="primary-navigation"
              className={`navbar-menu ${menuOpen ? "is-open" : ""}`}
              aria-label="Primary navigation"
            >
              <div className="navbar-links">
                {navItems.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    className={`navbar-link ${
                      location.pathname === item.path ||
                      (item.path === "/check-in" &&
                        location.pathname.startsWith("/check-in"))
                        ? "is-active"
                        : ""
                    }`}
                    onClick={() => goTo(item.path)}
                  >
                    {item.label}
                  </button>
                ))}

                <button
                  type="button"
                  className="navbar-link"
                  onClick={handleLogout}
                >
                  Logout
                </button>
              </div>

              <button
                type="button"
                className="navbar-cta"
                onClick={() => goTo("/create-event")}
              >
                + Create Event
              </button>
            </nav>
          </>
        )}
      </div>
    </header>
  );
}

export default Navbar;
