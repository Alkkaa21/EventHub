from datetime import datetime

from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import serializers

from .models import Event, Registration


class EventSerializer(serializers.ModelSerializer):
    registered_count = serializers.IntegerField(read_only=True, default=0)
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
            current_date = instance.date
            current_time = instance.time
            current_start = timezone.make_aware(
                datetime.combine(current_date, current_time),
                timezone.get_current_timezone(),
            )
            if current_start <= timezone.now():
                raise serializers.ValidationError(
                    {"detail": "Cannot edit an event that has already started."}
                )

            # Capacity validation
            if "capacity" in attrs:
                new_capacity = attrs["capacity"]
                current_registration_count = Registration.objects.filter(event=instance).count()
                if new_capacity < current_registration_count:
                    raise serializers.ValidationError(
                        {
                            "capacity": [
                                f"Capacity cannot be less than the current registration count ({current_registration_count})."
                            ]
                        }
                    )

        # 2. Date and Time validation (applicable to both creation and update)
        check_date = attrs.get("date", getattr(instance, "date", None))
        check_time = attrs.get("time", getattr(instance, "time", None))

        if check_date is not None and check_time is not None:
            new_event_datetime = timezone.make_aware(
                datetime.combine(check_date, check_time),
                timezone.get_current_timezone(),
            )
            if new_event_datetime <= timezone.now():
                raise serializers.ValidationError(
                    {"date": ["Event date and time cannot be set to the past."]}
                )

        return attrs


class RegistrationSerializer(serializers.ModelSerializer):
    event_title = serializers.CharField(source="event.title", read_only=True)
    event_date = serializers.DateField(source="event.date", read_only=True)
    event_time = serializers.TimeField(source="event.time", read_only=True)
    event_venue = serializers.CharField(source="event.venue", read_only=True)

    class Meta:
        model = Registration
        fields = [
            "id",
            "event",
            "event_title",
            "event_date",
            "event_time",
            "event_venue",
            "registered_at",
        ]
        read_only_fields = ["id", "registered_at"]

    def validate(self, data):
        """Fast pre-checks. Not race-safe on their own; create() is authoritative."""
        event = data["event"]
        user = self.context["request"].user

        if Registration.objects.filter(user=user, event=event).exists():
            raise serializers.ValidationError(
                "You are already registered for this event."
            )

        event_datetime = timezone.make_aware(
            datetime.combine(event.date, event.time),
            timezone.get_current_timezone(),
        )
        if event_datetime <= timezone.now():
            raise serializers.ValidationError("The event has already started.")

        if Registration.objects.filter(event=event).count() >= event.capacity:
            raise serializers.ValidationError("This event is full.")

        return data

    def create(self, validated_data):
        user = validated_data["user"]
        event_id = validated_data["event"].pk

        try:
            with transaction.atomic():
                # Lock the Event row before counting registrations
                event = Event.objects.select_for_update().get(pk=event_id)

                if Registration.objects.filter(event=event).count() >= event.capacity:
                    raise serializers.ValidationError(
                        {"non_field_errors": ["This event is full."]}
                    )

                if Registration.objects.filter(user=user, event=event).exists():
                    raise serializers.ValidationError(
                        {"non_field_errors": ["You are already registered for this event."]}
                    )

                return Registration.objects.create(user=user, event=event)
        except IntegrityError:
            raise serializers.ValidationError(
                {"non_field_errors": ["You are already registered for this event."]}
            )