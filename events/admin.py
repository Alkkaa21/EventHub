from django.contrib import admin

from .models import Event, Payment, Registration

admin.site.register(Event)
admin.site.register(Registration)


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
