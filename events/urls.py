from django.urls import path

from .views import (
    CancelRegistrationView,
    CreatePaymentOrderView,
    EventCreateView,
    EventDetailUpdateView,
    EventListView,
    MyEventsView,
    MyRegistrationsView,
    RegisterForEventView,
    VerifyPaymentView,
)

urlpatterns = [
    path('', EventListView.as_view(), name='event-list'),
    path('create/', EventCreateView.as_view(), name='event-create'),
    path('my-events/', MyEventsView.as_view(), name='my-events'),
    path('<int:id>/', EventDetailUpdateView.as_view(), name='event-detail-update'),
    path('register/', RegisterForEventView.as_view(), name='event-register'),
    path("registrations/<int:id>/", CancelRegistrationView.as_view(), name="cancel-registration"),
    path("my-registrations/", MyRegistrationsView.as_view(), name="my-registrations"),
    path("payments/create-order/", CreatePaymentOrderView.as_view(), name="payment-create-order"),
    path("payments/verify/", VerifyPaymentView.as_view(), name="payment-verify"),
]
