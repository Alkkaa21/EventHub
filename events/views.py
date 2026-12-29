from datetime import datetime
import logging

from django.db import transaction
from django.db.models import Count, F, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.settings import api_settings
from rest_framework.views import APIView

from .email import send_registration_confirmation_email
from .models import Event, Registration, Ticket
from .permissions import IsEventCreator
from .serializers import (
    EventSerializer,
    RegistrationSerializer,
    TicketCheckInSerializer,
    TicketSerializer,
)

logger = logging.getLogger("events.views")


class EventDetailUpdateView(APIView):
    permission_classes = [IsAuthenticated, IsEventCreator]

    def get(self, request, id):
        event = get_object_or_404(Event, id=id)
        self.check_object_permissions(request, event)
        reg_count = Registration.objects.filter(event=event).count()
        event.registered_count = reg_count
        event.spots_left = max(0, event.capacity - reg_count)
        serializer = EventSerializer(event, context={"request": request})
        return Response(serializer.data, status=status.HTTP_200_OK)

    def patch(self, request, id):
        with transaction.atomic():
            event = get_object_or_404(
                Event.objects.select_for_update(),
                id=id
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
                # Compute registered_count and spots_left for response
                reg_count = Registration.objects.filter(event=updated_event).count()
                updated_event.registered_count = reg_count
                updated_event.spots_left = max(0, updated_event.capacity - reg_count)
                response_serializer = EventSerializer(
                    updated_event,
                    context={"request": request}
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

            event_datetime = timezone.make_aware(
                datetime.combine(event.date, event.time),
                timezone.get_current_timezone(),
            )
            if event_datetime <= timezone.now():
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
    return Event.objects.annotate(
        registered_count=Count("registration"),
        spots_left=F("capacity") - Count("registration"),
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
        # 400 on validation errors, including "This event is full." from
        # validate(). A ValidationError raised in create() during save() is also
        # converted to a 400 by DRF's exception handler.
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
            .select_related("event")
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

            event_datetime = timezone.make_aware(
                datetime.combine(event.date, event.time),
                timezone.get_current_timezone(),
            )
            if event_datetime <= timezone.now():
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
            .select_related("event", "registration")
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
