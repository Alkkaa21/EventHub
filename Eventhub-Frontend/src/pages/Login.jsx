
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE, clearAuthTokens, setAuthTokens } from "../api";
import {
  consumeAuthNotice,
  getErrorMessage,
  throwIfNotOk,
} from "../errors";

const LOGIN_URL = `${API_BASE}/accounts/login/`;

function EyeIcon({ visible }) {
  if (visible) {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
        <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
        <line x1="1" y1="1" x2="23" y2="23" />
      </svg>
    );
  }
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function Login() {
  const [initialNotice] = useState(() => consumeAuthNotice());
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState(
    initialNotice?.type === "error" ? initialNotice.message : ""
  );
  const [notice, setNotice] = useState(
    initialNotice?.type === "success" ? initialNotice.message : ""
  );
  const [isLoading, setIsLoading] = useState(false);

  const navigate = useNavigate();

  async function handleLogin(event) {
    event.preventDefault();
    if (isLoading) return;

    setError("");
    setNotice("");
    setIsLoading(true);

    try {
      const response = await fetch(LOGIN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: identifier.trim(),
          password,
        }),
      });

      await throwIfNotOk(response, {
        unauthorizedMessage: "Invalid username/email or password.",
      });

      const data = await response.json();

      if (data.access && data.refresh) {
        setAuthTokens(data.access, data.refresh, rememberMe);
        navigate("/events");
      } else {
        clearAuthTokens();
        setError("Unexpected server response. Please try again.");
      }
    } catch (err) {
      clearAuthTokens();
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="page-transition">
      <Navbar minimal />
      <main className="login-page">
        <section className="login-card">
          <div className="login-brand">
            <span className="login-brand-icon" aria-hidden="true">E</span>
            <span>EventHub</span>
          </div>

          <h1>Welcome back</h1>
          <p className="login-subtitle">
            Sign in to discover events and manage your registrations.
          </p>

          <form onSubmit={handleLogin}>
            <div className="login-field">
              <label htmlFor="identifier">Username or email</label>
              <input
                id="identifier"
                type="text"
                placeholder="Enter your username or email"
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                autoComplete="username"
                disabled={isLoading}
                required
              />
            </div>

            <div className="login-field">
              <label htmlFor="password">Password</label>
              <div className="password-input-wrap">
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="Enter your password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                  disabled={isLoading}
                  required
                />
                <button
                  type="button"
                  className="password-toggle-btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  disabled={isLoading}
                >
                  <EyeIcon visible={showPassword} />
                </button>
              </div>
            </div>

            <div className="remember-row">
              <label className="checkbox-field" htmlFor="remember-me">
                <input
                  id="remember-me"
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(event) => setRememberMe(event.target.checked)}
                  disabled={isLoading}
                />
                <span>Remember me on this device</span>
              </label>
            </div>

            {notice && (
              <p className="create-event-success" role="status">
                {notice}
              </p>
            )}

            {error && (
              <p className="login-error" role="alert">
                {error}
              </p>
            )}

            <button
              className="login-submit"
              type="submit"
              disabled={isLoading || !identifier.trim() || !password}
            >
              {isLoading ? (
                <span className="btn-loading-content">
                  <span className="btn-spinner" aria-hidden="true"></span>
                  Signing in...
                </span>
              ) : (
                "Sign in"
              )}
            </button>
          </form>

          <p className="login-footer">
            New to EventHub?{" "}
            <Link to="/register" className="auth-switch-link">
              Create an account
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}

export default Login;
