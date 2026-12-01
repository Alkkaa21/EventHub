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


def _annotated_events_queryset():
    return Event.objects.annotate(
        registered_count=Count("registration"),
        spots_left=F("capacity") - Count("registration"),
    ).order_by("date", "time")


class EventListView(APIView):
    def get(self, request):
        events = _annotated_events_queryset()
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
