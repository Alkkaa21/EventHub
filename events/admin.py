from django.contrib import admin

from .models import Event, Payment, Registration, Ticket

admin.site.register(Event)
admin.site.register(Registration)


@admin.register(Ticket)
class TicketAdmin(admin.ModelAdmin):
    list_display = ("id", "user", "event", "status", "created_at", "cancelled_at")
    list_filter = ("status",)
    search_fields = ("user__username", "event__title", "token")
    readonly_fields = ("token", "created_at", "cancelled_at")


@admin.register(Payment)
class PaymentAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "razorpay_order_id",
        "razorpay_payment_id",
        "user",
        "event",
        "event_title_snapshot",
        "amount",
        "status",
        "expires_at",
        "verified_at",
    )
    list_filter = ("status", "currency")
    search_fields = (
        "razorpay_order_id",
        "razorpay_payment_id",
        "user__username",
        "event_title_snapshot",
    )
    readonly_fields = ("created_at", "updated_at")