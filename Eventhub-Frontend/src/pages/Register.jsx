import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import { API_BASE } from "../api";
import {
  ApiError,
  getErrorMessage,
  setAuthNotice,
  throwIfNotOk,
} from "../errors";

const REGISTER_URL = `${API_BASE}/accounts/register/`;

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

function Register() {
  const navigate = useNavigate();
  const redirectTimerRef = useRef(null);

  const [formData, setFormData] = useState({
    full_name: "",
    username: "",
    email: "",
    password: "",
    confirm_password: "",
  });
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [generalError, setGeneralError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  function handleChange(event) {
    const { name, value } = event.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
    if (generalError) {
      setGeneralError("");
    }
  }

  function validateForm() {
    const errors = {};
    const fullName = formData.full_name.trim();
    const username = formData.username.trim();
    const email = formData.email.trim();

    if (!fullName) {
      errors.full_name = "Full name is required.";
    }
    if (!username) {
      errors.username = "Username is required.";
    }
    if (!email) {
      errors.email = "Email address is required.";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.email = "Enter a valid email address.";
    }
    if (!formData.password) {
      errors.password = "Password is required.";
    }
    if (!formData.confirm_password) {
      errors.confirm_password = "Please confirm your password.";
    } else if (
      formData.password &&
      formData.password !== formData.confirm_password
    ) {
      errors.confirm_password = "Passwords do not match.";
    }

    return errors;
  }

  async function handleRegister(event) {
    event.preventDefault();
    if (isLoading || successMessage) return;

    setGeneralError("");
    const clientErrors = validateForm();
    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors);
      return;
    }

    setFieldErrors({});
    setIsLoading(true);

    try {
      const response = await fetch(REGISTER_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          full_name: formData.full_name.trim(),
          username: formData.username.trim(),
          email: formData.email.trim().toLowerCase(),
          password: formData.password,
          confirm_password: formData.confirm_password,
        }),
      });

      await throwIfNotOk(response);

      setSuccessMessage(
        "Account created successfully! Redirecting to Sign In..."
      );
      setAuthNotice(
        "Account created successfully! Please sign in with your new credentials.",
        "success"
      );

      redirectTimerRef.current = setTimeout(() => {
        navigate("/", { replace: true });
      }, 1100);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.fieldErrors &&
        Object.keys(err.fieldErrors).length > 0
      ) {
        setFieldErrors(err.fieldErrors);
      } else {
        setGeneralError(getErrorMessage(err));
      }
    } finally {
      setIsLoading(false);
    }
  }

  const isDisabled = isLoading || Boolean(successMessage);

  return (
    <div className="page-transition">
      <Navbar minimal />
      <main className="login-page">
        <section className="login-card">
          <div className="login-brand">
            <span className="login-brand-icon" aria-hidden="true">
              E
            </span>
            <span>EventHub</span>
          </div>

          <h1>Create account</h1>
          <p className="login-subtitle">
            Join EventHub to discover experiences, register for events, and host
            your own.
          </p>

          <form onSubmit={handleRegister} noValidate>
            <div className="login-field">
              <label htmlFor="full_name">Full name</label>
              <input
                id="full_name"
                name="full_name"
                type="text"
                placeholder="Enter your full name"
                value={formData.full_name}
                onChange={handleChange}
                className={fieldErrors.full_name ? "has-error" : ""}
                aria-invalid={Boolean(fieldErrors.full_name)}
                aria-describedby={
                  fieldErrors.full_name ? "full_name-error" : undefined
                }
                autoComplete="name"
                disabled={isDisabled}
                required
              />
              {fieldErrors.full_name && (
                <p id="full_name-error" className="field-error" role="alert">
                  {fieldErrors.full_name}
                </p>
              )}
            </div>

            <div className="login-field">
              <label htmlFor="username">Username</label>
              <input
                id="username"
                name="username"
                type="text"
                placeholder="Choose a unique username"
                value={formData.username}
                onChange={handleChange}
                className={fieldErrors.username ? "has-error" : ""}
                aria-invalid={Boolean(fieldErrors.username)}
                aria-describedby={
                  fieldErrors.username ? "username-error" : undefined
                }
                autoComplete="username"
                disabled={isDisabled}
                required
              />
              {fieldErrors.username && (
                <p id="username-error" className="field-error" role="alert">
                  {fieldErrors.username}
                </p>
              )}
            </div>

            <div className="login-field">
              <label htmlFor="email">Email address</label>
              <input
                id="email"
                name="email"
                type="email"
                placeholder="you@example.com"
                value={formData.email}
                onChange={handleChange}
                className={fieldErrors.email ? "has-error" : ""}
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? "email-error" : undefined}
                autoComplete="email"
                disabled={isDisabled}
                required
              />
              {fieldErrors.email && (
                <p id="email-error" className="field-error" role="alert">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <div className="login-field">
              <label htmlFor="password">Password</label>
              <div className="password-input-wrap">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="Create a strong password"
                  value={formData.password}
                  onChange={handleChange}
                  className={fieldErrors.password ? "has-error" : ""}
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={
                    fieldErrors.password ? "password-error" : undefined
                  }
                  autoComplete="new-password"
                  disabled={isDisabled}
                  required
                />
                <button
                  type="button"
                  className="password-toggle-btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  disabled={isDisabled}
                >
                  <EyeIcon visible={showPassword} />
                </button>
              </div>
              {fieldErrors.password && (
                <p id="password-error" className="field-error" role="alert">
                  {fieldErrors.password}
                </p>
              )}
            </div>

            <div className="login-field">
              <label htmlFor="confirm_password">Confirm password</label>
              <div className="password-input-wrap">
                <input
                  id="confirm_password"
                  name="confirm_password"
                  type={showConfirmPassword ? "text" : "password"}
                  placeholder="Re-enter your password"
                  value={formData.confirm_password}
                  onChange={handleChange}
                  className={fieldErrors.confirm_password ? "has-error" : ""}
                  aria-invalid={Boolean(fieldErrors.confirm_password)}
                  aria-describedby={
                    fieldErrors.confirm_password
                      ? "confirm_password-error"
                      : undefined
                  }
                  autoComplete="new-password"
                  disabled={isDisabled}
                  required
                />
                <button
                  type="button"
                  className="password-toggle-btn"
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  aria-label={
                    showConfirmPassword
                      ? "Hide confirm password"
                      : "Show confirm password"
                  }
                  aria-pressed={showConfirmPassword}
                  disabled={isDisabled}
                >
                  <EyeIcon visible={showConfirmPassword} />
                </button>
              </div>
              {fieldErrors.confirm_password && (
                <p
                  id="confirm_password-error"
                  className="field-error"
                  role="alert"
                >
                  {fieldErrors.confirm_password}
                </p>
              )}
            </div>

            {generalError && (
              <p className="login-error" role="alert">
                {generalError}
              </p>
            )}

            {successMessage && (
              <p className="create-event-success" role="status">
                {successMessage}
              </p>
            )}

            <button
              className="login-submit"
              type="submit"
              disabled={isDisabled}
            >
              {isLoading ? (
                <span className="btn-loading-content">
                  <span className="btn-spinner" aria-hidden="true"></span>
                  Creating account...
                </span>
              ) : (
                "Create account"
              )}
            </button>
          </form>

          <p className="login-footer">
            Already have an account?{" "}
            <Link to="/" className="auth-switch-link">
              Sign in
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}

export default Register;
