from django.contrib import admin

from .models import Event, Registration, Ticket

admin.site.register(Event)
admin.site.register(Registration)


@admin.register(Ticket)
class TicketAdmin(admin.ModelAdmin):
    list_display = ("id", "user", "event", "status", "created_at", "cancelled_at")
    list_filter = ("status",)
    search_fields = ("user__username", "event__title", "token")
    readonly_fields = ("token", "created_at", "cancelled_at")
