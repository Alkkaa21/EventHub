from django.urls import path

from .views import (
    CancelRegistrationView,
    EventCreateView,
    EventDetailUpdateView,
    EventListView,
    MyEventsView,
    MyRegistrationsView,
    MyTicketsView,
    OrganizerDashboardView,
    RegisterForEventView,
    TicketCheckInView,
)

urlpatterns = [
    path('', EventListView.as_view(), name='event-list'),
    path('create/', EventCreateView.as_view(), name='event-create'),
    path('my-events/', MyEventsView.as_view(), name='my-events'),
    path('organizer/dashboard/', OrganizerDashboardView.as_view(), name='organizer-dashboard'),
    path('<int:id>/', EventDetailUpdateView.as_view(), name='event-detail-update'),
    path('register/', RegisterForEventView.as_view(), name='event-register'),
    path("registrations/<int:id>/", CancelRegistrationView.as_view(), name="cancel-registration"),
    path("my-registrations/", MyRegistrationsView.as_view(), name="my-registrations"),
    path("my-tickets/", MyTicketsView.as_view(), name="my-tickets"),
    path("tickets/check-in/", TicketCheckInView.as_view(), name="ticket-check-in"),
]
