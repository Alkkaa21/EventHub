import json
import logging
import urllib.error
import urllib.request

from django.conf import settings
from django.utils import timezone

from .models import Registration

logger = logging.getLogger("events.email")

RESEND_EMAILS_URL = "https://api.resend.com/emails"


def _post_resend_email(payload, api_key):
    """Send an email via Resend's HTTPS API."""
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        RESEND_EMAILS_URL,
        data=body,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "EventHub/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        return response.status


def send_registration_confirmation_email(registration):
    """
    Send one registration confirmation email via Resend's HTTPS API.

    Prevents duplicate emails for the same registration using an atomic
    conditional update on `confirmation_email_sent_at`. Delivery failures are
    logged and swallowed so a successful registration is never rolled back.
    """
    recipient = (getattr(registration.user, "email", "") or "").strip()
    if not recipient:
        logger.info(
            "Skipping confirmation email for registration_id=%s: user has no email.",
            registration.id,
        )
        return False

    api_key = getattr(settings, "RESEND_API_KEY", "") or ""
    if not api_key:
        logger.info(
            "Skipping confirmation email for registration_id=%s: RESEND_API_KEY is not configured.",
            registration.id,
        )
        return False

    # Atomically claim the right to send so concurrent/repeated triggers
    # cannot send duplicate confirmation emails for the same registration.
    claimed_at = timezone.now()
    updated = Registration.objects.filter(
        pk=registration.pk,
        confirmation_email_sent_at__isnull=True,
    ).update(confirmation_email_sent_at=claimed_at)

    if updated == 0:
        logger.info(
            "Skipping duplicate confirmation email for registration_id=%s.",
            registration.id,
        )
        return False

    event = registration.event
    attendee_name = (
        registration.user.get_full_name() or registration.user.username or "Attendee"
    )
    event_date = event.date.strftime("%d %b %Y")
    event_time = event.time.strftime("%I:%M %p").lstrip("0")

    subject = f"Registration Confirmed: {event.title}"
    text_body = (
        f"Hi {attendee_name},\n\n"
        f"Your registration for {event.title} is confirmed.\n\n"
        f"Event Details:\n"
        f"- Date: {event_date}\n"
        f"- Time: {event_time}\n"
        f"- Venue: {event.venue}\n\n"
        f"You can view your ticket and QR code in the My Tickets section of EventHub.\n"
    )

    from_email = getattr(
        settings, "RESEND_FROM_EMAIL", "EventHub <onboarding@resend.dev>"
    )
    payload = {
        "from": from_email,
        "to": [recipient],
        "subject": subject,
        "text": text_body,
    }

    try:
        status_code = _post_resend_email(payload, api_key)
        logger.info(
            "Sent registration confirmation email for registration_id=%s event_id=%s status=%s.",
            registration.id,
            event.id,
            status_code,
        )
        return True
    except urllib.error.HTTPError as exc:
        logger.error(
            "Email provider HTTP error for registration_id=%s event_id=%s status=%s.",
            registration.id,
            event.id,
            exc.code,
        )
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        logger.error(
            "Email provider network error for registration_id=%s event_id=%s error=%s.",
            registration.id,
            event.id,
            type(exc).__name__,
        )
    except Exception as exc:
        logger.exception(
            "Unexpected error sending confirmation email for registration_id=%s event_id=%s error=%s.",
            registration.id,
            event.id,
            type(exc).__name__,
        )

    # Clear the claim so a manual/retry trigger can attempt delivery later.
    Registration.objects.filter(
        pk=registration.pk,
        confirmation_email_sent_at=claimed_at,
    ).update(confirmation_email_sent_at=None)
    return False
