import { Navigate } from "react-router-dom";
import { jwtDecode } from "jwt-decode";
import { clearAuthTokens, getRefreshToken } from "../api";
import { setSessionExpiredNotice } from "../errors";

function isTokenValid(token) {
  if (!token) return false;
  try {
    const { exp } = jwtDecode(token);
    return typeof exp === "number" && exp * 1000 > Date.now();
  } catch {
    return false;
  }
}

function ProtectedRoute({ children }) {
  // The access token may be expired; apiFetch refreshes it on demand.
  // The session is only dead when the refresh token is gone or expired.
  const refreshToken = getRefreshToken();
  if (!isTokenValid(refreshToken)) {
    if (refreshToken) {
      setSessionExpiredNotice();
    }
    clearAuthTokens();
    return <Navigate to="/login" replace />;
  }

  return children;
}

export default ProtectedRoute;