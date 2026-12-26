from datetime import datetime
from decimal import Decimal

from django.conf import settings
from django.utils import timezone

from .models import Payment


class RazorpayConfigurationError(Exception):
    """Raised when Razorpay credentials or SDK are unavailable."""


class RazorpaySignatureError(Exception):
    """Raised when Razorpay payment signature verification fails."""


class RazorpayNetworkError(Exception):
    """Raised when communicating with Razorpay fails due to a transient/network error."""


def rupees_to_paise(amount):
    """Convert an INR rupee Decimal amount to integer paise without using float."""
    if not isinstance(amount, Decimal):
        amount = Decimal(str(amount))
    paise = (amount * Decimal("100")).to_integral_exact()
    if paise <= 0:
        raise ValueError("Payment amount must be greater than zero.")
    return int(paise)


def get_razorpay_client():
    """Return an authenticated Razorpay SDK client using backend-only settings."""
    key_id = getattr(settings, "RAZORPAY_KEY_ID", "")
    key_secret = getattr(settings, "RAZORPAY_KEY_SECRET", "")
    if not key_id or not key_secret:
        raise RazorpayConfigurationError(
            "Payment gateway is not configured."
        )

    try:
        import razorpay
    except ImportError as exc:
        raise RazorpayConfigurationError(
            "Razorpay SDK is not installed."
        ) from exc

    return razorpay.Client(auth=(key_id, key_secret))


def is_razorpay_network_error(exc):
    """Return True for network/timeout/transient gateway errors from Razorpay."""
    if isinstance(exc, (ConnectionError, TimeoutError, OSError)):
        return True

    if exc.__class__.__name__ in {
        "BadGatewayError",
        "GatewayError",
        "ServerError",
        "RequestException",
        "ConnectionError",
        "Timeout",
    }:
        return True

    try:
        import requests

        if isinstance(exc, requests.RequestException):
            return True
    except ImportError:
        pass

    return False


def verify_payment_signature(client, payload):
    """Verify Razorpay HMAC signature, raising RazorpaySignatureError on mismatch."""
    try:
        client.utility.verify_payment_signature(payload)
    except RazorpaySignatureError:
        raise
    except Exception as exc:
        if exc.__class__.__name__ == "SignatureVerificationError":
            raise RazorpaySignatureError("Invalid payment signature.") from exc
        if is_razorpay_network_error(exc):
            raise RazorpayNetworkError(
                "Could not verify payment with Razorpay right now. Please retry."
            ) from exc
        raise RazorpaySignatureError("Invalid payment signature.") from exc


def get_event_start_datetime(event):
    """Return the timezone-aware start datetime for an event."""
    return timezone.make_aware(
        datetime.combine(event.date, event.time),
        timezone.get_current_timezone(),
    )


def has_event_started(event, now=None):
    """Return True if the event start datetime is at or before `now`."""
    current = now if now is not None else timezone.now()
    return get_event_start_datetime(event) <= current


def release_expired_holds(event, now=None):
    """Mark pending holds for `event` whose expiry has passed as EXPIRED."""
    current = now if now is not None else timezone.now()
    return Payment.objects.filter(
        event=event,
        status=Payment.Status.PENDING,
        expires_at__lte=current,
    ).update(status=Payment.Status.EXPIRED, updated_at=current)


def get_active_hold_count(event, now=None, exclude_user=None):
    """Count active (unexpired pending) seat holds for `event`."""
    current = now if now is not None else timezone.now()
    qs = Payment.objects.filter(
        event=event,
        status=Payment.Status.PENDING,
        expires_at__gt=current,
    )
    if exclude_user is not None:
        qs = qs.exclude(user=exclude_user)
    return qs.count()
