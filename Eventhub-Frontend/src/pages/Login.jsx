
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE } from "../api";
import {
  consumeSessionNotice,
  getErrorMessage,
  throwIfNotOk,
} from "../errors";

const LOGIN_URL = `${API_BASE}/accounts/login/`;

function Login() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(() => consumeSessionNotice());
  const [isLoading, setIsLoading] = useState(false);

  const navigate = useNavigate();

  async function handleLogin(event) {
    event.preventDefault();

    setError("");
    setIsLoading(true);

    try {
      const response = await fetch(LOGIN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: username.trim(),
          password,
        }),
      });

      await throwIfNotOk(response, {
        unauthorizedMessage: "Invalid username or password.",
      });

      const data = await response.json();

      if (data.access && data.refresh) {
        localStorage.setItem("access", data.access);
        localStorage.setItem("refresh", data.refresh);

        navigate("/events");
      } else {
        localStorage.removeItem("access");
        localStorage.removeItem("refresh");
        setError("Unexpected server response. Please try again.");
      }
    } catch (err) {
      localStorage.removeItem("access");
      localStorage.removeItem("refresh");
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
              <label htmlFor="username">Username</label>
              <input
                id="username"
                type="text"
                placeholder="Enter your username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                required
              />
            </div>

            <div className="login-field">
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                placeholder="Enter your password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                required
              />
            </div>

            {error && (
              <p className="login-error" role="alert">
                {error}
              </p>
            )}

            <button
              className="login-submit"
              type="submit"
              disabled={isLoading || !username.trim() || !password}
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
            Your next experience starts here.
          </p>
        </section>
      </main>
    </div>
  );
}

export default Login;
