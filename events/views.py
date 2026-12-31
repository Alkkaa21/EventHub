from datetime import datetime, timedelta
import logging

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Count, F, Q, Value
from django.db.models.functions import Greatest
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.settings import api_settings
from rest_framework.views import APIView

from .email import send_registration_confirmation_email
from .models import Event, Payment, Registration, Ticket
from .payments import (
    RazorpayConfigurationError,
    RazorpayNetworkError,
    RazorpaySignatureError,
    get_active_hold_count,
    get_razorpay_client,
    has_event_started,
    is_razorpay_network_error,
    release_expired_holds,
    rupees_to_paise,
    verify_payment_signature,
)
from .permissions import IsEventCreator
from .serializers import (
    CreatePaymentOrderSerializer,
    EventSerializer,
    RegistrationSerializer,
    TicketCheckInSerializer,
    TicketSerializer,
    VerifyPaymentSerializer,
)

logger = logging.getLogger("events.views")


def _attach_event_counts(event, now=None):
    current = now if now is not None else timezone.now()
    reg_count = Registration.objects.filter(event=event).count()
    active_hold_count = get_active_hold_count(event, now=current)
    event.registered_count = reg_count
    event.active_hold_count = active_hold_count
    event.spots_left = max(0, event.capacity - reg_count - active_hold_count)
    return event


def _order_response_payload(payment, key_id, reused=False):
    return {
        "order_id": payment.razorpay_order_id,
        "amount": payment.amount_paise,
        "amount_rupees": str(payment.amount),
        "currency": payment.currency,
        "key_id": key_id,
        "expires_at": payment.expires_at,
        "event_id": payment.event_id,
        "event_title": payment.event.title if payment.event_id else payment.event_title_snapshot,
        "reused": reused,
    }


class EventDetailUpdateView(APIView):
    permission_classes = [IsAuthenticated, IsEventCreator]

    def get(self, request, id):
        event = get_object_or_404(Event, id=id)
        self.check_object_permissions(request, event)
        _attach_event_counts(event)
        serializer = EventSerializer(event, context={"request": request})
        return Response(serializer.data, status=status.HTTP_200_OK)

    def patch(self, request, id):
        with transaction.atomic():
            event = get_object_or_404(
                Event.objects.select_for_update(),
                id=id,
            )

            # Check object permission
            self.check_object_permissions(request, event)

            serializer = EventSerializer(
                event,
                data=request.data,
                partial=True,
                context={"request": request},
            )
            if serializer.is_valid():
                updated_event = serializer.save()
                _attach_event_counts(updated_event)
                response_serializer = EventSerializer(
                    updated_event,
                    context={"request": request},
                )
                return Response(response_serializer.data, status=status.HTTP_200_OK)

            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request, id):
        with transaction.atomic():
            event = get_object_or_404(
                Event.objects.select_for_update(),
                id=id,
            )
            self.check_object_permissions(request, event)

            if Registration.objects.filter(event=event).exists():
                return Response(
                    {"detail": "Cannot delete an event with existing registrations."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            now = timezone.now()
            if Payment.objects.filter(
                event=event,
                status=Payment.Status.PENDING,
                expires_at__gt=now,
            ).exists():
                return Response(
                    {"detail": "Cannot delete an event with active seat holds."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if has_event_started(event, now=now):
                return Response(
                    {"detail": "Cannot delete an event that has already started."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            event.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)


EVENT_ORDERING_MAP = {
    "date": ("date", "time", "id"),
    "-date": ("-date", "-time", "-id"),
}


def _annotated_events_queryset():
    now = timezone.now()
    active_hold_filter = Q(
        payments__status=Payment.Status.PENDING,
        payments__expires_at__gt=now,
    )
    registered_count_expr = Count("registration", distinct=True)
    active_hold_count_expr = Count(
        "payments",
        filter=active_hold_filter,
        distinct=True,
    )
    return Event.objects.annotate(
        registered_count=registered_count_expr,
        active_hold_count=active_hold_count_expr,
        spots_left=Greatest(
            Value(0),
            F("capacity") - registered_count_expr - active_hold_count_expr,
        ),
    ).order_by(*EVENT_ORDERING_MAP["date"])


def _parse_date_param(raw_value):
    """Parse a YYYY-MM-DD query parameter, returning None if invalid."""
    try:
        return parse_date(raw_value)
    except ValueError:
        return None


def _parse_bool_param(raw_value):
    """Parse a boolean query parameter ('true'/'false'), raising ValueError if invalid."""
    lowered = raw_value.strip().lower()
    if lowered == "true":
        return True
    if lowered == "false":
        return False
    raise ValueError("Invalid boolean value. Expected 'true' or 'false'.")


def _filter_and_order_events(queryset, query_params):
    """Validate query parameters and apply ORM filtering and ordering."""
    errors = {}

    search = query_params.get("search", "").strip()
    raw_date_from = query_params.get("date_from", "").strip()
    raw_date_to = query_params.get("date_to", "").strip()
    raw_free = query_params.get("free", "").strip()
    raw_upcoming = query_params.get("upcoming", "").strip()
    raw_ordering = query_params.get("ordering", "").strip()

    date_from = None
    if raw_date_from:
        date_from = _parse_date_param(raw_date_from)
        if date_from is None:
            errors["date_from"] = ["Invalid date format. Expected YYYY-MM-DD."]

    date_to = None
    if raw_date_to:
        date_to = _parse_date_param(raw_date_to)
        if date_to is None:
            errors["date_to"] = ["Invalid date format. Expected YYYY-MM-DD."]

    if date_from is not None and date_to is not None and date_from > date_to:
        errors["date_from"] = ["Start date cannot be after end date."]

    free_flag = None
    if raw_free:
        try:
            free_flag = _parse_bool_param(raw_free)
        except ValueError as exc:
            errors["free"] = [str(exc)]

    upcoming_flag = None
    if raw_upcoming:
        try:
            upcoming_flag = _parse_bool_param(raw_upcoming)
        except ValueError as exc:
            errors["upcoming"] = [str(exc)]

    order_fields = EVENT_ORDERING_MAP["date"]
    if raw_ordering:
        if raw_ordering not in EVENT_ORDERING_MAP:
            errors["ordering"] = [
                "Invalid ordering value. Allowed values: 'date', '-date'."
            ]
        else:
            order_fields = EVENT_ORDERING_MAP[raw_ordering]

    if errors:
        return None, errors

    if search:
        queryset = queryset.filter(
            Q(title__icontains=search) | Q(description__icontains=search)
        )

    if date_from is not None:
        queryset = queryset.filter(date__gte=date_from)

    if date_to is not None:
        queryset = queryset.filter(date__lte=date_to)

    if free_flag is True:
        queryset = queryset.filter(price=0)
    elif free_flag is False:
        queryset = queryset.filter(price__gt=0)

    if upcoming_flag is not None:
        now = timezone.localtime(timezone.now())
        today = now.date()
        current_time = now.time()
        if upcoming_flag is True:
            queryset = queryset.filter(
                Q(date__gt=today) | Q(date=today, time__gt=current_time)
            )
        else:
            queryset = queryset.filter(
                Q(date__lt=today) | Q(date=today, time__lte=current_time)
            )

    return queryset.order_by(*order_fields), None


class EventListView(APIView):
    def get(self, request):
        queryset = _annotated_events_queryset()
        events, errors = _filter_and_order_events(queryset, request.query_params)
        if errors is not None:
            return Response(errors, status=status.HTTP_400_BAD_REQUEST)

        pagination_class = api_settings.DEFAULT_PAGINATION_CLASS
        paginator = pagination_class() if pagination_class else None
        if paginator is not None:
            page = paginator.paginate_queryset(events, request, view=self)
            if page is not None:
                serializer = EventSerializer(
                    page, many=True, context={"request": request}
                )
                return paginator.get_paginated_response(serializer.data)

        serializer = EventSerializer(events, many=True, context={"request": request})
        return Response(serializer.data)


class MyEventsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        events = _annotated_events_queryset().filter(creator=request.user)
        serializer = EventSerializer(events, many=True, context={"request": request})
        return Response(serializer.data)


class EventCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = EventSerializer(data=request.data, context={"request": request})

        if serializer.is_valid():
            serializer.save(creator=request.user)
            return Response(serializer.data, status=status.HTTP_201_CREATED)

        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class RegisterForEventView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = RegistrationSerializer(
            data=request.data,
            context={"request": request},
        )
        serializer.is_valid(raise_exception=True)
        registration = serializer.save(user=request.user)
        logger.info(
            "Registration created registration_id=%s event_id=%s user_id=%s.",
            registration.id,
            registration.event_id,
            request.user.id,
        )
        send_registration_confirmation_email(registration)

        return Response(serializer.data, status=status.HTTP_201_CREATED)


class MyRegistrationsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        registrations = (
            Registration.objects.filter(user=request.user)
            .select_related("event", "payment")
            .order_by("event__date", "event__time", "id")
        )

        serializer = RegistrationSerializer(registrations, many=True)
        return Response(serializer.data)


class CancelRegistrationView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, id):
        with transaction.atomic():
            registration = get_object_or_404(
                Registration.objects.select_related("event"),
                id=id,
                user=request.user,
            )
            # Acquire exclusive lock on the Event row to prevent race conditions
            # with concurrent registrations or cancellations.
            event = Event.objects.select_for_update().get(pk=registration.event_id)

            # Block cancellation only when this registration has a linked payment.
            # Users who registered while an event was free can still cancel.
            if Payment.objects.filter(registration=registration).exists():
                return Response(
                    {
                        "detail": (
                            "Paid registrations cannot be cancelled. "
                            "Refunds are not supported."
                        )
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if has_event_started(event):
                return Response(
                    {"detail": "Cannot cancel registration after the event has started."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            now = timezone.now()
            Ticket.objects.filter(
                registration=registration,
                status=Ticket.Status.VALID,
            ).update(
                status=Ticket.Status.CANCELLED,
                cancelled_at=now,
                registration=None,
            )

            registration.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)


class MyTicketsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        tickets = (
            Ticket.objects.filter(user=request.user)
            .select_related("event", "registration", "registration__payment")
            .order_by("event__date", "event__time", "id")
        )
        serializer = TicketSerializer(tickets, many=True)
        return Response(serializer.data)


class TicketCheckInView(APIView):
    permission_classes = [IsAuthenticated, IsEventCreator]

    def post(self, request):
        serializer = TicketCheckInSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        token = serializer.validated_data["token"]
        expected_event_id = serializer.validated_data.get("event")

        with transaction.atomic():
            try:
                ticket = (
                    Ticket.objects.select_related("event", "user")
                    .select_for_update(of=("self",))
                    .get(token=token)
                )
            except Ticket.DoesNotExist:
                return Response(
                    {
                        "status": "invalid_ticket",
                        "detail": "Invalid ticket. No ticket found for this QR code.",
                    },
                    status=status.HTTP_404_NOT_FOUND,
                )

            self.check_object_permissions(request, ticket.event)

            if expected_event_id is not None and ticket.event_id != expected_event_id:
                return Response(
                    {
                        "status": "wrong_event",
                        "detail": "This ticket does not belong to the selected event.",
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if ticket.status != Ticket.Status.VALID:
                return Response(
                    {
                        "status": "invalid_ticket",
                        "detail": "This ticket has been cancelled and is no longer valid.",
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if ticket.checked_in_at is not None:
                return Response(
                    {
                        "status": "already_checked_in",
                        "detail": "This ticket has already been checked in.",
                        "checked_in_at": ticket.checked_in_at,
                        "ticket": {
                            "id": ticket.id,
                            "event_id": ticket.event_id,
                            "event_title": ticket.event.title,
                            "attendee_username": ticket.user.username,
                            "checked_in_at": ticket.checked_in_at,
                        },
                    },
                    status=status.HTTP_409_CONFLICT,
                )

            ticket.checked_in_at = timezone.now()
            ticket.checked_in_by = request.user
            ticket.save(update_fields=["checked_in_at", "checked_in_by"])

            return Response(
                {
                    "status": "checked_in",
                    "detail": "Check-in successful.",
                    "checked_in_at": ticket.checked_in_at,
                    "ticket": {
                        "id": ticket.id,
                        "event_id": ticket.event_id,
                        "event_title": ticket.event.title,
                        "event_date": ticket.event.date,
                        "event_time": ticket.event.time,
                        "event_venue": ticket.event.venue,
                        "attendee_username": ticket.user.username,
                        "checked_in_at": ticket.checked_in_at,
                    },
                },
                status=status.HTTP_200_OK,
            )


class OrganizerDashboardView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        events = list(
            Event.objects.filter(creator=request.user)
            .annotate(registered_count=Count("registration"))
            .order_by("date", "time", "id")
        )

        total_events = len(events)
        total_registrations = sum(event.registered_count for event in events)
        event_summaries = [
            {
                "id": event.id,
                "title": event.title,
                "date": event.date,
                "time": event.time,
                "venue": event.venue,
                "capacity": event.capacity,
                "registered_count": event.registered_count,
                "spots_left": max(0, event.capacity - event.registered_count),
            }
            for event in events
        ]

        logger.info(
            "Organizer dashboard loaded user_id=%s total_events=%s total_registrations=%s.",
            request.user.id,
            total_events,
            total_registrations,
        )

        return Response(
            {
                "total_events": total_events,
                "total_registrations": total_registrations,
                "events": event_summaries,
            },
            status=status.HTTP_200_OK,
        )


class CreatePaymentOrderView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = CreatePaymentOrderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        event_id = serializer.validated_data["event"].pk

        try:
            with transaction.atomic():
                event = Event.objects.select_for_update().get(pk=event_id)
                now = timezone.now()

                if has_event_started(event, now=now):
                    return Response(
                        {"detail": "The event has already started."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                if event.price <= 0:
                    return Response(
                        {
                            "detail": (
                                "This event is free. Use the standard registration endpoint."
                            )
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                if Registration.objects.filter(user=request.user, event=event).exists():
                    return Response(
                        {"detail": "You are already registered for this event."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                # Clear expired holds for this event before checking user holds / capacity
                release_expired_holds(event, now=now)

                existing_hold = (
                    Payment.objects.select_for_update()
                    .filter(
                        user=request.user,
                        event=event,
                        status=Payment.Status.PENDING,
                        expires_at__gt=now,
                    )
                    .first()
                )
                if existing_hold is not None:
                    return Response(
                        _order_response_payload(
                            existing_hold,
                            key_id=settings.RAZORPAY_KEY_ID,
                            reused=True,
                        ),
                        status=status.HTTP_200_OK,
                    )

                occupied = (
                    Registration.objects.filter(event=event).count()
                    + get_active_hold_count(event, now=now)
                )
                if occupied >= event.capacity:
                    return Response(
                        {"detail": "This event is full."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                amount_paise = rupees_to_paise(event.price)
                client = get_razorpay_client()

                receipt = f"evt_{event.id}_u_{request.user.id}_{int(now.timestamp())}"[:40]
                order_payload = {
                    "amount": amount_paise,
                    "currency": "INR",
                    "receipt": receipt,
                    # Explicitly request immediate auto-capture of authorized payments.
                    "payment_capture": 1,
                }
                try:
                    razorpay_order = client.order.create(data=order_payload)
                except Exception as exc:
                    if is_razorpay_network_error(exc):
                        raise RazorpayNetworkError(
                            "Could not reach Razorpay to create the order. Please retry."
                        ) from exc
                    raise RazorpayNetworkError(
                        "Failed to create payment order with Razorpay. Please retry."
                    ) from exc

                order_id = razorpay_order.get("id")
                if not order_id:
                    raise RazorpayNetworkError(
                        "Razorpay returned an invalid order response. Please retry."
                    )

                hold_minutes = getattr(settings, "SEAT_HOLD_MINUTES", 10)
                payment = Payment.objects.create(
                    user=request.user,
                    event=event,
                    event_title_snapshot=event.title,
                    amount=event.price,
                    amount_paise=amount_paise,
                    currency="INR",
                    razorpay_order_id=order_id,
                    status=Payment.Status.PENDING,
                    expires_at=now + timedelta(minutes=hold_minutes),
                )

                return Response(
                    _order_response_payload(
                        payment,
                        key_id=settings.RAZORPAY_KEY_ID,
                        reused=False,
                    ),
                    status=status.HTTP_201_CREATED,
                )
        except RazorpayConfigurationError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except RazorpayNetworkError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        except IntegrityError:
            return Response(
                {"detail": "A pending payment hold already exists for this event. Please retry."},
                status=status.HTTP_409_CONFLICT,
            )


class VerifyPaymentView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = VerifyPaymentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        razorpay_order_id = serializer.validated_data["razorpay_order_id"]
        razorpay_payment_id = serializer.validated_data["razorpay_payment_id"]
        razorpay_signature = serializer.validated_data["razorpay_signature"]

        # Scope strictly to request.user so users cannot verify another user's order.
        payment_lookup = get_object_or_404(
            Payment.objects.select_related("event", "registration"),
            razorpay_order_id=razorpay_order_id,
            user=request.user,
        )

        try:
            client = get_razorpay_client()
            verify_payment_signature(
                client,
                {
                    "razorpay_order_id": razorpay_order_id,
                    "razorpay_payment_id": razorpay_payment_id,
                    "razorpay_signature": razorpay_signature,
                },
            )
            try:
                fetched_payment = client.payment.fetch(razorpay_payment_id)
            except Exception as exc:
                if is_razorpay_network_error(exc):
                    raise RazorpayNetworkError(
                        "Could not confirm payment with Razorpay right now. Please retry."
                    ) from exc
                raise RazorpayNetworkError(
                    "Unable to retrieve payment status from Razorpay. Please retry."
                ) from exc
        except RazorpayConfigurationError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except RazorpaySignatureError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except RazorpayNetworkError as exc:
            # Leave payment and seat hold intact so the user can retry safely.
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        if not isinstance(fetched_payment, dict):
            return Response(
                {"detail": "Invalid payment response from Razorpay. Please retry."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        if fetched_payment.get("order_id") != payment_lookup.razorpay_order_id:
            return Response(
                {"detail": "Payment does not match the specified order."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if fetched_payment.get("currency") != payment_lookup.currency:
            return Response(
                {"detail": "Payment currency does not match the order currency."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if fetched_payment.get("amount") != payment_lookup.amount_paise:
            return Response(
                {"detail": "Payment amount does not match the expected order amount."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        fetched_status = fetched_payment.get("status")
        if fetched_status == "authorized":
            # Payment is authorized but not yet captured; keep hold intact for retry.
            return Response(
                {
                    "detail": (
                        "Payment is authorized but not yet captured. "
                        "Please retry verification shortly."
                    ),
                    "status": "authorized",
                },
                status=status.HTTP_409_CONFLICT,
            )

        if fetched_status != "captured":
            return Response(
                {
                    "detail": (
                        f"Payment has not been captured (status: {fetched_status or 'unknown'})."
                    ),
                    "status": fetched_status or "unknown",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            # Lock order matches the rest of the codebase: Event first, then Payment.
            event = None
            if payment_lookup.event_id is not None:
                event = Event.objects.select_for_update().filter(
                    pk=payment_lookup.event_id
                ).first()

            payment = Payment.objects.select_for_update().get(pk=payment_lookup.pk)
            now = timezone.now()

            # Idempotent handling for repeated verification of the same payment
            if payment.status == Payment.Status.COMPLETED:
                if payment.razorpay_payment_id == razorpay_payment_id:
                    registration_data = (
                        RegistrationSerializer(payment.registration).data
                        if payment.registration_id is not None
                        else None
                    )
                    return Response(
                        {
                            "status": payment.status,
                            "order_id": payment.razorpay_order_id,
                            "payment_id": payment.razorpay_payment_id,
                            "already_verified": True,
                            "registration": registration_data,
                        },
                        status=status.HTTP_200_OK,
                    )
                return Response(
                    {"detail": "This order has already been completed with a different payment."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if payment.status == Payment.Status.NEEDS_REVIEW:
                return Response(
                    {
                        "detail": payment.review_reason
                        or "This payment has been recorded for manual review.",
                        "status": payment.status,
                        "order_id": payment.razorpay_order_id,
                        "payment_id": payment.razorpay_payment_id,
                    },
                    status=status.HTTP_409_CONFLICT,
                )

            if (
                Payment.objects.filter(razorpay_payment_id=razorpay_payment_id)
                .exclude(pk=payment.pk)
                .exists()
            ):
                return Response(
                    {"detail": "This payment ID is already associated with another order."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # Event deleted after order creation/expiry: record for review, never lose payment
            if event is None:
                payment.razorpay_payment_id = razorpay_payment_id
                payment.razorpay_signature = razorpay_signature
                payment.status = Payment.Status.NEEDS_REVIEW
                payment.verified_at = now
                payment.review_reason = (
                    "Payment was captured, but the event no longer exists. Recorded for review."
                )
                payment.save(
                    update_fields=[
                        "razorpay_payment_id",
                        "razorpay_signature",
                        "status",
                        "verified_at",
                        "review_reason",
                        "updated_at",
                    ]
                )
                return Response(
                    {
                        "detail": payment.review_reason,
                        "status": payment.status,
                        "order_id": payment.razorpay_order_id,
                        "payment_id": payment.razorpay_payment_id,
                    },
                    status=status.HTTP_409_CONFLICT,
                )

            if Registration.objects.filter(user=request.user, event=event).exists():
                payment.razorpay_payment_id = razorpay_payment_id
                payment.razorpay_signature = razorpay_signature
                payment.status = Payment.Status.NEEDS_REVIEW
                payment.verified_at = now
                payment.review_reason = (
                    "Payment was captured, but you are already registered for this event. "
                    "Recorded for review."
                )
                payment.save(
                    update_fields=[
                        "razorpay_payment_id",
                        "razorpay_signature",
                        "status",
                        "verified_at",
                        "review_reason",
                        "updated_at",
                    ]
                )
                return Response(
                    {
                        "detail": payment.review_reason,
                        "status": payment.status,
                        "order_id": payment.razorpay_order_id,
                        "payment_id": payment.razorpay_payment_id,
                    },
                    status=status.HTTP_409_CONFLICT,
                )

            is_hold_active = (
                payment.status == Payment.Status.PENDING
                and payment.expires_at > now
            )

            if not is_hold_active:
                # Release other expired holds on this event before recounting.
                Payment.objects.filter(
                    event=event,
                    status=Payment.Status.PENDING,
                    expires_at__lte=now,
                ).exclude(pk=payment.pk).update(
                    status=Payment.Status.EXPIRED,
                    updated_at=now,
                )

                # Exclude this user's own newer pending hold so it doesn't count against them.
                occupied = (
                    Registration.objects.filter(event=event).count()
                    + get_active_hold_count(event, now=now, exclude_user=request.user)
                )
                if occupied >= event.capacity:
                    payment.razorpay_payment_id = razorpay_payment_id
                    payment.razorpay_signature = razorpay_signature
                    payment.status = Payment.Status.NEEDS_REVIEW
                    payment.verified_at = now
                    payment.review_reason = (
                        "Payment was captured after your seat hold expired and no seats remain. "
                        "Your payment has been recorded for manual review."
                    )
                    payment.save(
                        update_fields=[
                            "razorpay_payment_id",
                            "razorpay_signature",
                            "status",
                            "verified_at",
                            "review_reason",
                            "updated_at",
                        ]
                    )
                    return Response(
                        {
                            "detail": payment.review_reason,
                            "status": payment.status,
                            "order_id": payment.razorpay_order_id,
                            "payment_id": payment.razorpay_payment_id,
                        },
                        status=status.HTTP_409_CONFLICT,
                    )

            registration = Registration.objects.create(user=request.user, event=event)
            Ticket.objects.create(
                registration=registration, user=request.user, event=event
            )
            transaction.on_commit(
                lambda: send_registration_confirmation_email(registration)
            )

            # Close any newer pending hold held by this same user for this event.
            Payment.objects.filter(
                user=request.user,
                event=event,
                status=Payment.Status.PENDING,
            ).exclude(pk=payment.pk).update(
                status=Payment.Status.EXPIRED,
                review_reason=f"Superseded by completed order {payment.razorpay_order_id}.",
                updated_at=now,
            )

            payment.registration = registration
            payment.razorpay_payment_id = razorpay_payment_id
            payment.razorpay_signature = razorpay_signature
            payment.status = Payment.Status.COMPLETED
            payment.verified_at = now
            payment.save(
                update_fields=[
                    "registration",
                    "razorpay_payment_id",
                    "razorpay_signature",
                    "status",
                    "verified_at",
                    "updated_at",
                ]
            )

            return Response(
                {
                    "status": payment.status,
                    "order_id": payment.razorpay_order_id,
                    "payment_id": payment.razorpay_payment_id,
                    "already_verified": False,
                    "registration": RegistrationSerializer(registration).data,
                },
                status=status.HTTP_200_OK,
            )
