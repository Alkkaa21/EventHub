import secrets

from django.db import migrations


def backfill_tickets_for_existing_registrations(apps, schema_editor):
    Registration = apps.get_model("events", "Registration")
    Ticket = apps.get_model("events", "Ticket")

    existing_reg_ids = set(
        Ticket.objects.exclude(registration_id=None).values_list(
            "registration_id", flat=True
        )
    )

    registrations_without_tickets = Registration.objects.exclude(
        id__in=existing_reg_ids
    ).order_by("id")

    for registration in registrations_without_tickets.iterator():
        if Ticket.objects.filter(
            user_id=registration.user_id,
            event_id=registration.event_id,
            status="valid",
        ).exists():
            continue

        Ticket.objects.create(
            registration_id=registration.id,
            user_id=registration.user_id,
            event_id=registration.event_id,
            token=secrets.token_urlsafe(32),
            status="valid",
        )


def noop_reverse(apps, schema_editor):
    # Keep generated tickets if rolling back only the data migration step.
    pass


class Migration(migrations.Migration):

    dependencies = [
        ("events", "0006_ticket"),
    ]

    operations = [
        migrations.RunPython(
            backfill_tickets_for_existing_registrations,
            noop_reverse,
        ),
    ]
