from datetime import datetime

import segno
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import serializers

from .models import Event, Registration, Ticket
from .payments import (
    get_active_hold_count,
    get_event_start_datetime,
    has_event_started,
)


def generate_ticket_qr_data_uri(token):
    """Generate an SVG QR data URI encoding only the opaque ticket token."""
    qr = segno.make(token, error="m")
    return qr.svg_data_uri(scale=6, border=4, dark="#000000", light="#FFFFFF")

class EventSerializer(serializers.ModelSerializer):
    registered_count = serializers.IntegerField(read_only=True, default=0)
    active_hold_count = serializers.IntegerField(read_only=True, default=0)
    spots_left = serializers.IntegerField(read_only=True, default=0)
    is_owner = serializers.SerializerMethodField()

    class Meta:
        model = Event
        fields = "__all__"
        read_only_fields = ["creator"]

    def get_is_owner(self, obj):
        request = self.context.get("request")
        if request and request.user and request.user.is_authenticated:
            return obj.creator_id == request.user.id
        return False

    def validate(self, attrs):
        # 1. If updating an existing event instance
        instance = getattr(self, "instance", None)

        if instance is not None:
            # Check if event has already started
            if has_event_started(instance):
                raise serializers.ValidationError(
                    {"detail": "Cannot edit an event that has already started."}
                )

            # Capacity validation counts both confirmed registrations and active holds
            if "capacity" in attrs:
                new_capacity = attrs["capacity"]
                now = timezone.now()
                current_registration_count = Registration.objects.filter(
                    event=instance
                ).count()
                active_hold_count = get_active_hold_count(instance, now=now)
                occupied_count = current_registration_count + active_hold_count
                if new_capacity < occupied_count:
                    if active_hold_count > 0:
                        message = (
                            f"Capacity cannot be less than the current registrations "
                            f"and active seat holds ({occupied_count}: "
                            f"{current_registration_count} registered, "
                            f"{active_hold_count} held)."
                        )
                    else:
                        message = (
                            f"Capacity cannot be less than the current registration count "
                            f"({current_registration_count})."
                        )
                    raise serializers.ValidationError({"capacity": [message]})

        # 2. Date and Time validation (applicable to both creation and update)
        check_date = attrs.get("date", getattr(instance, "date", None))
        check_time = attrs.get("time", getattr(instance, "time", None))

        if check_date is not None and check_time is not None:
            candidate = Event(date=check_date, time=check_time)
            if get_event_start_datetime(candidate) <= timezone.now():
                raise serializers.ValidationError(
                    {"date": ["Event date and time cannot be set to the past."]}
                )

        return attrs


class RegistrationSerializer(serializers.ModelSerializer):
    event_title = serializers.CharField(source="event.title", read_only=True)
    event_date = serializers.DateField(source="event.date", read_only=True)
    event_time = serializers.TimeField(source="event.time", read_only=True)
    event_venue = serializers.CharField(source="event.venue", read_only=True)
    is_paid = serializers.SerializerMethodField()

    class Meta:
        model = Registration
        fields = [
            "id",
            "event",
            "event_title",
            "event_date",
            "event_time",
            "event_venue",
            "is_paid",
            "registered_at",
        ]
        read_only_fields = ["id", "is_paid", "registered_at"]

    def get_is_paid(self, obj):
        return getattr(obj, "payment", None) is not None

    def validate(self, data):
        """Fast pre-checks. Not race-safe on their own; create() is authoritative."""
        event = data["event"]
        user = self.context["request"].user

        if event.price > 0:
            raise serializers.ValidationError(
                "Paid events require payment via Razorpay checkout."
            )

        if Registration.objects.filter(user=user, event=event).exists():
            raise serializers.ValidationError(
                "You are already registered for this event."
            )

        now = timezone.now()
        if has_event_started(event, now=now):
            raise serializers.ValidationError("The event has already started.")

        occupied = (
            Registration.objects.filter(event=event).count()
            + get_active_hold_count(event, now=now)
        )
        if occupied >= event.capacity:
            raise serializers.ValidationError("This event is full.")

        return data

    def create(self, validated_data):
        user = validated_data["user"]
        event_id = validated_data["event"].pk

        try:
            with transaction.atomic():
                # Lock the Event row before checking price, registrations, and active holds
                event = Event.objects.select_for_update().get(pk=event_id)
                now = timezone.now()

                if event.price > 0:
                    raise serializers.ValidationError(
                        {
                            "non_field_errors": [
                                "Paid events require payment via Razorpay checkout."
                            ]
                        }
                    )

                if has_event_started(event, now=now):
                    raise serializers.ValidationError(
                        {"non_field_errors": ["The event has already started."]}
                    )

                occupied = (
                    Registration.objects.filter(event=event).count()
                    + get_active_hold_count(event, now=now)
                )
                if occupied >= event.capacity:
                    raise serializers.ValidationError(
                        {"non_field_errors": ["This event is full."]}
                    )

                if Registration.objects.filter(user=user, event=event).exists():
                    raise serializers.ValidationError(
                        {"non_field_errors": ["You are already registered for this event."]}
                    )

                registration = Registration.objects.create(user=user, event=event)
                # Create the ticket atomically in the same transaction
                Ticket.objects.create(
                    registration=registration,
                    user=user,
                    event=event,
                )
                return registration
        except IntegrityError:
            raise serializers.ValidationError(
                {"non_field_errors": ["You are already registered for this event."]}
            )


class TicketSerializer(serializers.ModelSerializer):
    event_title = serializers.CharField(source="event.title", read_only=True)
    event_date = serializers.DateField(source="event.date", read_only=True)
    event_time = serializers.TimeField(source="event.time", read_only=True)
    event_venue = serializers.CharField(source="event.venue", read_only=True)
    is_valid = serializers.SerializerMethodField()
    is_checked_in = serializers.SerializerMethodField()
    qr_code = serializers.SerializerMethodField()
    is_paid = serializers.SerializerMethodField()

    class Meta:
        model = Ticket
        fields = [
            "id",
            "event",
            "event_title",
            "event_date",
            "event_time",
            "event_venue",
            "token",
            "status",
            "is_valid",
            "is_checked_in",
            "qr_code",
            "is_paid",
            "created_at",
            "cancelled_at",
            "checked_in_at",
        ]
        read_only_fields = fields

    def get_is_valid(self, obj):
        return obj.status == Ticket.Status.VALID

    def get_is_checked_in(self, obj):
        return obj.checked_in_at is not None
    def get_is_paid(self, obj):
        return getattr(obj.registration, "payment", None) is not None

    def get_qr_code(self, obj):
        if obj.status != Ticket.Status.VALID:
            return None
        return generate_ticket_qr_data_uri(obj.token)


class TicketCheckInSerializer(serializers.Serializer):
    token = serializers.CharField(
        required=True,
        allow_blank=False,
        trim_whitespace=True,
        max_length=64,
    )
    event = serializers.IntegerField(required=False, allow_null=True, min_value=1)
class CreatePaymentOrderSerializer(serializers.Serializer):
    event = serializers.PrimaryKeyRelatedField(queryset=Event.objects.all())


class VerifyPaymentSerializer(serializers.Serializer):
    razorpay_order_id = serializers.CharField(
        max_length=100,
        allow_blank=False,
        trim_whitespace=True,
    )
    razorpay_payment_id = serializers.CharField(
        max_length=100,
        allow_blank=False,
        trim_whitespace=True,
    )
    razorpay_signature = serializers.CharField(
        max_length=255,
        allow_blank=False,
        trim_whitespace=True,
    )
