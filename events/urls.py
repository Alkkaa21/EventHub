from django.urls import path
from .views import (
    EventListView,
    EventCreateView,
    EventDetailUpdateView,
    RegisterForEventView,
    MyRegistrationsView,
    CancelRegistrationView,
)

urlpatterns = [
    path('', EventListView.as_view(), name='event-list'),
    path('create/', EventCreateView.as_view(), name='event-create'),
    path('<int:id>/', EventDetailUpdateView.as_view(), name='event-detail-update'),
    path('register/', RegisterForEventView.as_view(), name='event-register'),
    path("registrations/<int:id>/", CancelRegistrationView.as_view(), name="cancel-registration"),
    path("my-registrations/", MyRegistrationsView.as_view(), name="my-registrations"),
]
