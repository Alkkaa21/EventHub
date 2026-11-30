from datetime import datetime

from django.db import transaction
from django.db.models import Count, F
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Event, Registration
from .permissions import IsEventCreator
from .serializers import EventSerializer, RegistrationSerializer


class EventDetailUpdateView(APIView):
    permission_classes = [IsAuthenticated, IsEventCreator]

    def get(self, request, id):
        event = get_object_or_404(Event, id=id)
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

            # Check if event has already started
            event_datetime = timezone.make_aware(
                datetime.combine(event.date, event.time),
                timezone.get_current_timezone(),
            )
            if event_datetime <= timezone.now():
                return Response(
                    {"detail": "Cannot edit an event that has already started."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # Capacity validation: capacity cannot be less than current registration count
            new_capacity = request.data.get("capacity")
            if new_capacity is not None:
                try:
                    new_capacity_int = int(new_capacity)
                except (ValueError, TypeError):
                    return Response(
                        {"capacity": ["A valid integer is required."]},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                current_registration_count = Registration.objects.filter(event=event).count()
                if new_capacity_int < current_registration_count:
                    return Response(
                        {
                            "capacity": [
                                f"Capacity cannot be less than the current registration count ({current_registration_count})."
                            ]
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            # Check date validation: event date cannot be changed to an invalid past date
            target_date = request.data.get("date")
            target_time = request.data.get("time")

            if target_date is not None or target_time is not None:
                try:
                    check_date = (
                        datetime.strptime(str(target_date), "%Y-%m-%d").date()
                        if target_date is not None
                        else event.date
                    )
                except ValueError:
                    check_date = event.date

                try:
                    if target_time is not None:
                        # Could be HH:MM or HH:MM:SS
                        time_str = str(target_time)
                        if len(time_str.split(":")) == 2:
                            check_time = datetime.strptime(time_str, "%H:%M").time()
                        else:
                            check_time = datetime.strptime(time_str, "%H:%M:%S").time()
                    else:
                        check_time = event.time
                except ValueError:
                    check_time = event.time

                new_event_datetime = timezone.make_aware(
                    datetime.combine(check_date, check_time),
                    timezone.get_current_timezone(),
                )
                if new_event_datetime <= timezone.now():
                    return Response(
                        {"date": ["Event date and time cannot be set to the past."]},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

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


class EventListView(APIView):
    def get(self, request):
        events = Event.objects.annotate(
            registered_count=Count("registration"),
            spots_left=F("capacity") - Count("registration"),
        ).order_by("date", "time")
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
        serializer.save(user=request.user)

        return Response(serializer.data, status=status.HTTP_201_CREATED)


class MyRegistrationsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        registrations = Registration.objects.filter(
            user=request.user
        ).select_related("event")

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

            registration.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
