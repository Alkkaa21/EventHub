from datetime import date, time, timedelta
from decimal import Decimal
import threading
from unittest import skipIf
from unittest.mock import MagicMock, patch
import urllib.error

import razorpay
from django.conf import settings
from django.contrib.auth.models import User
from django.db import connection
from django.test import override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase, APITransactionTestCase
from rest_framework_simplejwt.tokens import RefreshToken

from events.email import send_registration_confirmation_email
from events.models import Event, Payment, Registration, Ticket


class EventHubAPITests(APITestCase):
    def setUp(self):
        self.user1 = User.objects.create_user(
            username="user1", password="password123"
        )
        self.user2 = User.objects.create_user(
            username="user2", password="password123"
        )
        
        tomorrow = timezone.now().date() + timedelta(days=1)
        self.future_event = Event.objects.create(
            creator=self.user1,
            title="Future Event",
            description="A great event",
            date=tomorrow,
            time=time(10, 0),
            venue="Main Hall",
            capacity=1,
            price=0.00,
        )

        yesterday = timezone.now().date() - timedelta(days=1)
        self.past_event = Event.objects.create(
            creator=self.user1,
            title="Past Event",
            description="An old event",
            date=yesterday,
            time=time(10, 0),
            venue="Old Hall",
            capacity=10,
            price=0.00,
        )

    # 1. Registering for an event returns 201.
    def test_register_for_event_success(self):
        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            "/events/register/",
            {"event": self.future_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

    # 2. Registering twice returns 400 with "You are already registered".
    def test_register_twice_returns_400(self):
        self.client.force_authenticate(user=self.user1)
        response1 = self.client.post(
            "/events/register/",
            {"event": self.future_event.id},
            format="json",
        )
        self.assertEqual(response1.status_code, status.HTTP_201_CREATED)

        response2 = self.client.post(
            "/events/register/",
            {"event": self.future_event.id},
            format="json",
        )
        self.assertEqual(response2.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("You are already registered", str(response2.data))

    # 3. Registering for a full event (capacity=1, second user) returns 400 with "This event is full."
    def test_register_full_event_returns_400(self):
        self.client.force_authenticate(user=self.user1)
        response1 = self.client.post(
            "/events/register/",
            {"event": self.future_event.id},
            format="json",
        )
        self.assertEqual(response1.status_code, status.HTTP_201_CREATED)

        self.client.force_authenticate(user=self.user2)
        response2 = self.client.post(
            "/events/register/",
            {"event": self.future_event.id},
            format="json",
        )
        self.assertEqual(response2.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("This event is full.", str(response2.data))

    # 4. Registering for an event that already started returns 400.
    def test_register_event_already_started_returns_400(self):
        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            "/events/register/",
            {"event": self.past_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    # 5. Creating an event with capacity=0 or price=-5 returns 400 with messages
    # "Ensure this value is greater than or equal to 1." and "...to 0.".
    def test_create_event_invalid_capacity_and_price(self):
        self.client.force_authenticate(user=self.user1)
        tomorrow = timezone.now().date() + timedelta(days=2)
        response = self.client.post(
            "/events/create/",
            {
                "title": "Invalid Event",
                "description": "Desc",
                "date": str(tomorrow),
                "time": "14:00:00",
                "venue": "Test Venue",
                "capacity": 0,
                "price": -5,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn(
            "Ensure this value is greater than or equal to 1.",
            str(response.data.get("capacity", "")),
        )
        self.assertIn(
            "Ensure this value is greater than or equal to 0.",
            str(response.data.get("price", "")),
        )

    # 6. Login with a wrong password returns 401; with missing fields returns 400.
    def test_login_wrong_password_returns_401(self):
        response = self.client.post(
            "/accounts/login/",
            {"username": "user1", "password": "wrongpassword"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_login_missing_fields_returns_400(self):
        response = self.client.post(
            "/accounts/login/",
            {"username": "user1"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    # 7. POSTing a valid refresh token to the refresh URL returns a new "access".
    def test_refresh_token_returns_new_access(self):
        refresh = RefreshToken.for_user(self.user1)
        response = self.client.post(
            "/accounts/token/refresh/",
            {"refresh": str(refresh)},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("access", response.data)

    # 8. Calling the register endpoint without a token returns 401.
    def test_register_without_token_returns_401(self):
        self.client.logout()
        response = self.client.post(
            "/events/register/",
            {"event": self.future_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    # 9. Capacity and remaining-seat calculations in the event list response.
    def test_event_list_capacity_and_remaining_seats(self):
        # future_event has capacity=1, initially registered_count=0, spots_left=1
        response = self.client.get("/events/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        target = next(
            (e for e in response.data["results"] if e["id"] == self.future_event.id),
            None,
        )
        self.assertIsNotNone(target)
        self.assertEqual(target["registered_count"], 0)
        self.assertEqual(target["spots_left"], 1)

        # Register user1 for future_event
        Registration.objects.create(user=self.user1, event=self.future_event)

        response2 = self.client.get("/events/")
        self.assertEqual(response2.status_code, status.HTTP_200_OK)
        target2 = next(
            (e for e in response2.data["results"] if e["id"] == self.future_event.id),
            None,
        )
        self.assertEqual(target2["registered_count"], 1)
        self.assertEqual(target2["spots_left"], 0)

    # 10. Query count remains constant (no N+1 queries) as events scale.
    def test_event_list_constant_queries(self):
        # Warmup or baseline query count with 2 events (1 COUNT + 1 paginated SELECT)
        with self.assertNumQueries(2):
            response = self.client.get("/events/")
            self.assertEqual(response.status_code, status.HTTP_200_OK)

        # Create 10 more events and some registrations
        tomorrow = timezone.now().date() + timedelta(days=5)
        for i in range(10):
            ev = Event.objects.create(
                creator=self.user1,
                title=f"Batch Event {i}",
                description="desc",
                date=tomorrow,
                time=time(11, 0),
                venue="Hall",
                capacity=5,
                price=0,
            )
            Registration.objects.create(user=self.user1, event=ev)

        # Query count must remain constant (2 queries) despite having 12 events
        page_size = settings.REST_FRAMEWORK["PAGE_SIZE"]
        with self.assertNumQueries(2):
            response = self.client.get("/events/")
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            self.assertEqual(response.data["count"], 12)
            self.assertEqual(len(response.data["results"]), min(12, page_size))

    # 11. Successful cancellation returns 204 and frees up the seat.
    def test_cancel_registration_success(self):
        reg = Registration.objects.create(user=self.user1, event=self.future_event)
        self.client.force_authenticate(user=self.user1)

        response = self.client.delete(f"/events/registrations/{reg.id}/")
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Registration.objects.filter(id=reg.id).exists())

        # Verification that the freed seat becomes available
        list_response = self.client.get("/events/")
        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        target = next(
            (e for e in list_response.data["results"] if e["id"] == self.future_event.id),
            None,
        )
        self.assertEqual(target["registered_count"], 0)
        self.assertEqual(target["spots_left"], 1)

    # 12. Cancellation by a different user returns 404.
    def test_cancel_registration_by_different_user_returns_404(self):
        reg = Registration.objects.create(user=self.user1, event=self.future_event)
        self.client.force_authenticate(user=self.user2)

        response = self.client.delete(f"/events/registrations/{reg.id}/")
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertTrue(Registration.objects.filter(id=reg.id).exists())

    # 13. Cancellation after the event has started returns 400.
    def test_cancel_registration_after_event_started_returns_400(self):
        reg = Registration.objects.create(user=self.user1, event=self.past_event)
        self.client.force_authenticate(user=self.user1)

        response = self.client.delete(f"/events/registrations/{reg.id}/")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("started", str(response.data))
        self.assertTrue(Registration.objects.filter(id=reg.id).exists())

    # 14. Cancellation of a nonexistent registration returns 404.
    def test_cancel_nonexistent_registration_returns_404(self):
        self.client.force_authenticate(user=self.user1)
        response = self.client.delete("/events/registrations/99999/")
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    # 15. Unauthenticated user cannot cancel registration.
    def test_cancel_registration_unauthenticated_returns_401(self):
        reg = Registration.objects.create(user=self.user1, event=self.future_event)
        response = self.client.delete(f"/events/registrations/{reg.id}/")
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    # 16. Full event accepts a new registration after cancellation frees a seat.
    def test_freed_seat_allows_new_user_registration(self):
        # future_event has capacity=1. user1 registers, making it full.
        reg1 = Registration.objects.create(user=self.user1, event=self.future_event)

        # user2 attempts to register and gets rejected (400 full)
        self.client.force_authenticate(user=self.user2)
        full_res = self.client.post(
            "/events/register/",
            {"event": self.future_event.id},
            format="json",
        )
        self.assertEqual(full_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("full", str(full_res.data))

        # user1 cancels their registration
        self.client.force_authenticate(user=self.user1)
        del_res = self.client.delete(f"/events/registrations/{reg1.id}/")
        self.assertEqual(del_res.status_code, status.HTTP_204_NO_CONTENT)

        # user2 can now successfully register for the freed seat
        self.client.force_authenticate(user=self.user2)
        success_res = self.client.post(
            "/events/register/",
            {"event": self.future_event.id},
            format="json",
        )
        self.assertEqual(success_res.status_code, status.HTTP_201_CREATED)
        self.assertTrue(
            Registration.objects.filter(user=self.user2, event=self.future_event).exists()
        )


@skipIf(
    connection.vendor == "sqlite",
    "SQLite ignores select_for_update() row locking, so row-level concurrency guarantees cannot be tested on SQLite.",
)
class EventRegistrationConcurrencyTests(APITransactionTestCase):
    def setUp(self):
        self.creator = User.objects.create_user(
            username="creator", password="password123"
        )
        tomorrow = timezone.now().date() + timedelta(days=2)
        # Event with exactly 1 available seat
        self.event = Event.objects.create(
            creator=self.creator,
            title="Exclusive Workshop",
            description="Only 1 seat",
            date=tomorrow,
            time=time(14, 0),
            venue="Room 101",
            capacity=1,
            price=0.00,
        )

        # 10 distinct competing users
        self.competing_users = [
            User.objects.create_user(
                username=f"competitor_{i}", password="password123"
            )
            for i in range(10)
        ]

    def test_concurrent_registration_race_condition(self):
        """
        Ten threads register concurrently for an event with capacity=1.
        Exactly one registration must succeed with HTTP 201, while all 9 others
        must be rejected with HTTP 400 ('This event is full.').
        """
        results = []
        results_lock = threading.Lock()
        threads = []
        barrier = threading.Barrier(len(self.competing_users))

        def register_user(user):
            try:
                # Force authenticate a dedicated test client per thread
                from rest_framework.test import APIClient

                client = APIClient()
                client.force_authenticate(user=user)

                # Synchronize threads so they strike at the exact same instant
                barrier.wait(timeout=10)

                response = client.post(
                    "/events/register/",
                    {"event": self.event.id},
                    format="json",
                )
                with results_lock:
                    results.append((user.username, response.status_code, response.data))
            finally:
                # Close DB connection for this thread to avoid connection pool exhaustion
                connection.close()

        for user in self.competing_users:
            t = threading.Thread(target=register_user, args=(user,))
            threads.append(t)
            t.start()

        for t in threads:
            t.join()

        # Count 201 Created and 400 Bad Request
        status_codes = [r[1] for r in results]
        success_count = status_codes.count(status.HTTP_201_CREATED)
        rejected_count = status_codes.count(status.HTTP_400_BAD_REQUEST)

        self.assertEqual(len(results), 10)
        self.assertEqual(
            success_count,
            1,
            f"Expected exactly 1 success, got {success_count}. Statuses: {status_codes}",
        )
        self.assertEqual(
            rejected_count,
            9,
            f"Expected exactly 9 rejections, got {rejected_count}. Statuses: {status_codes}",
        )
        for _, code, data in results:
            if code == status.HTTP_400_BAD_REQUEST:
                self.assertIn("This event is full.", str(data))

        # Confirm database state: exactly 1 registration created
        db_registrations = Registration.objects.filter(event=self.event)
        self.assertEqual(db_registrations.count(), 1)


class EditEventAPITests(APITestCase):
    def setUp(self):
        self.creator = User.objects.create_user(
            username="creator", password="password123"
        )
        self.other_user = User.objects.create_user(
            username="other_user", password="password123"
        )
        self.registrant = User.objects.create_user(
            username="registrant", password="password123"
        )

        tomorrow = timezone.now().date() + timedelta(days=2)
        self.future_event = Event.objects.create(
            creator=self.creator,
            title="Future Event",
            description="Initial description",
            date=tomorrow,
            time=time(14, 0),
            venue="Hall A",
            capacity=10,
            price=25.00,
        )

        yesterday = timezone.now().date() - timedelta(days=1)
        self.past_event = Event.objects.create(
            creator=self.creator,
            title="Past Event",
            description="Started event description",
            date=yesterday,
            time=time(10, 0),
            venue="Hall B",
            capacity=10,
            price=15.00,
        )

    # 1. Successful event update by its creator
    def test_successful_event_update_by_creator(self):
        self.client.force_authenticate(user=self.creator)
        response = self.client.patch(
            f"/events/{self.future_event.id}/",
            {"title": "Updated Title", "venue": "New Venue"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.future_event.refresh_from_db()
        self.assertEqual(self.future_event.title, "Updated Title")
        self.assertEqual(self.future_event.venue, "New Venue")
        self.assertTrue(response.data["is_owner"])

    # 2. Update attempt by another authenticated user
    def test_update_attempt_by_non_creator_forbidden(self):
        self.client.force_authenticate(user=self.other_user)
        response = self.client.patch(
            f"/events/{self.future_event.id}/",
            {"title": "Hacked Title"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.future_event.refresh_from_db()
        self.assertEqual(self.future_event.title, "Future Event")

    # 3. Update attempt by an unauthenticated user
    def test_update_attempt_by_unauthenticated_user_unauthorized(self):
        response = self.client.patch(
            f"/events/{self.future_event.id}/",
            {"title": "Anonymous Edit"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.future_event.refresh_from_db()
        self.assertEqual(self.future_event.title, "Future Event")

    # 4. Capacity reduction below existing registration count
    def test_capacity_reduction_below_registration_count_rejected(self):
        # Register 3 users
        for i in range(3):
            u = User.objects.create_user(f"reg_user_{i}", "password123")
            Registration.objects.create(user=u, event=self.future_event)

        self.client.force_authenticate(user=self.creator)
        # Attempt to set capacity to 2 (below 3)
        response = self.client.patch(
            f"/events/{self.future_event.id}/",
            {"capacity": 2},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("capacity", response.data)
        self.future_event.refresh_from_db()
        self.assertEqual(self.future_event.capacity, 10)

        # Setting capacity equal to or greater than registration count succeeds
        response_valid = self.client.patch(
            f"/events/{self.future_event.id}/",
            {"capacity": 3},
            format="json",
        )
        self.assertEqual(response_valid.status_code, status.HTTP_200_OK)
        self.future_event.refresh_from_db()
        self.assertEqual(self.future_event.capacity, 3)

    # 5. Editing an event that has already started
    def test_editing_started_event_rejected(self):
        self.client.force_authenticate(user=self.creator)
        response = self.client.patch(
            f"/events/{self.past_event.id}/",
            {"title": "Cannot Edit"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("started", str(response.data))
        self.past_event.refresh_from_db()
        self.assertEqual(self.past_event.title, "Past Event")

    # 6. Creator field cannot be changed through API
    def test_creator_cannot_be_changed_through_api(self):
        self.client.force_authenticate(user=self.creator)
        response = self.client.patch(
            f"/events/{self.future_event.id}/",
            {"creator": self.other_user.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.future_event.refresh_from_db()
        self.assertEqual(self.future_event.creator, self.creator)

    # 7. Event date cannot be changed to past date
    def test_date_cannot_be_changed_to_past(self):
        yesterday = timezone.now().date() - timedelta(days=2)
        self.client.force_authenticate(user=self.creator)
        response = self.client.patch(
            f"/events/{self.future_event.id}/",
            {"date": str(yesterday)},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("date", response.data)
        self.future_event.refresh_from_db()
        self.assertNotEqual(self.future_event.date, yesterday)


class DeleteAndMyEventsAPITests(APITestCase):
    def setUp(self):
        self.creator = User.objects.create_user(
            username="creator_del", password="password123"
        )
        self.other_user = User.objects.create_user(
            username="other_del", password="password123"
        )
        self.registrant = User.objects.create_user(
            username="registrant_del", password="password123"
        )

        tomorrow = timezone.now().date() + timedelta(days=2)
        self.creator_event = Event.objects.create(
            creator=self.creator,
            title="Creator Future Event",
            description="Owned by creator",
            date=tomorrow,
            time=time(15, 0),
            venue="Studio A",
            capacity=10,
            price=20.00,
        )
        self.other_event = Event.objects.create(
            creator=self.other_user,
            title="Other User Event",
            description="Owned by other user",
            date=tomorrow,
            time=time(16, 0),
            venue="Studio B",
            capacity=15,
            price=0.00,
        )

        yesterday = timezone.now().date() - timedelta(days=1)
        self.started_event = Event.objects.create(
            creator=self.creator,
            title="Started Event",
            description="Already started",
            date=yesterday,
            time=time(10, 0),
            venue="Old Studio",
            capacity=5,
            price=0.00,
        )

    # 1. Successful deletion of an event without registrations
    def test_delete_event_without_registrations_returns_204(self):
        self.client.force_authenticate(user=self.creator)
        response = self.client.delete(f"/events/{self.creator_event.id}/")
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Event.objects.filter(id=self.creator_event.id).exists())

    # 2. Deletion by a non-owner
    def test_delete_event_by_non_owner_returns_403(self):
        self.client.force_authenticate(user=self.other_user)
        response = self.client.delete(f"/events/{self.creator_event.id}/")
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(Event.objects.filter(id=self.creator_event.id).exists())

    # 3. Deletion of an event with existing registrations
    def test_delete_event_with_registrations_returns_400(self):
        reg = Registration.objects.create(
            user=self.registrant, event=self.creator_event
        )
        self.client.force_authenticate(user=self.creator)
        response = self.client.delete(f"/events/{self.creator_event.id}/")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("registrations", str(response.data).lower())
        self.assertTrue(Event.objects.filter(id=self.creator_event.id).exists())
        self.assertTrue(Registration.objects.filter(id=reg.id).exists())

    # 4. Deletion by an unauthenticated user
    def test_delete_event_unauthenticated_returns_401(self):
        response = self.client.delete(f"/events/{self.creator_event.id}/")
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertTrue(Event.objects.filter(id=self.creator_event.id).exists())

    # 5. Deletion of a nonexistent event
    def test_delete_nonexistent_event_returns_404(self):
        self.client.force_authenticate(user=self.creator)
        response = self.client.delete("/events/999999/")
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    # 6. Deletion of an event that has already started is rejected
    def test_delete_started_event_returns_400(self):
        self.client.force_authenticate(user=self.creator)
        response = self.client.delete(f"/events/{self.started_event.id}/")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("started", str(response.data).lower())
        self.assertTrue(Event.objects.filter(id=self.started_event.id).exists())

    # 7. My Events endpoint returns only events created by the logged-in user
    def test_my_events_returns_only_creators_events(self):
        Registration.objects.create(user=self.registrant, event=self.creator_event)
        self.client.force_authenticate(user=self.creator)
        response = self.client.get("/events/my-events/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        returned_ids = {ev["id"] for ev in response.data}
        self.assertEqual(
            returned_ids, {self.creator_event.id, self.started_event.id}
        )
        self.assertNotIn(self.other_event.id, returned_ids)

        creator_ev_data = next(
            ev for ev in response.data if ev["id"] == self.creator_event.id
        )
        self.assertEqual(creator_ev_data["registered_count"], 1)
        self.assertEqual(creator_ev_data["spots_left"], 9)
        self.assertTrue(creator_ev_data["is_owner"])

    def test_my_events_unauthenticated_returns_401(self):
        response = self.client.get("/events/my-events/")
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)


class EventSearchFilterOrderingAPITests(APITestCase):
    def setUp(self):
        self.creator = User.objects.create_user(
            username="filter_creator", password="password123"
        )
        today = timezone.localtime(timezone.now()).date()
        self.past_date = today - timedelta(days=5)
        self.near_date = today + timedelta(days=2)
        self.mid_date = today + timedelta(days=5)
        self.far_date = today + timedelta(days=10)

        self.past_free = Event.objects.create(
            creator=self.creator,
            title="Past Python Meetup",
            description="Retrospective on Django",
            date=self.past_date,
            time=time(10, 0),
            venue="Old Hall",
            capacity=30,
            price=0.00,
        )
        self.near_paid = Event.objects.create(
            creator=self.creator,
            title="Django Summit",
            description="Deep dive into ORM and APIs",
            date=self.near_date,
            time=time(9, 0),
            venue="Center A",
            capacity=100,
            price=49.99,
        )
        self.mid_free = Event.objects.create(
            creator=self.creator,
            title="Community Design Workshop",
            description="Learn Django templates and React",
            date=self.mid_date,
            time=time(14, 0),
            venue="Studio B",
            capacity=25,
            price=0.00,
        )
        self.far_free = Event.objects.create(
            creator=self.creator,
            title="Python Open Source Hackday",
            description="Free coding sprint for everyone",
            date=self.far_date,
            time=time(11, 0),
            venue="Hub C",
            capacity=50,
            price=0.00,
        )

    def test_search_by_event_title(self):
        response = self.client.get("/events/", {"search": "python"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        titles = [ev["title"] for ev in response.data["results"]]
        self.assertEqual(
            titles,
            ["Past Python Meetup", "Python Open Source Hackday"],
        )

    def test_search_by_event_description(self):
        response = self.client.get("/events/", {"search": "django"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        ids = {ev["id"] for ev in response.data["results"]}
        self.assertEqual(
            ids,
            {self.past_free.id, self.near_paid.id, self.mid_free.id},
        )

    def test_filter_free_events(self):
        response = self.client.get("/events/", {"free": "true"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        ids = [ev["id"] for ev in response.data["results"]]
        self.assertEqual(
            ids,
            [self.past_free.id, self.mid_free.id, self.far_free.id],
        )
        self.assertNotIn(self.near_paid.id, ids)

    def test_filter_upcoming_events(self):
        response = self.client.get("/events/", {"upcoming": "true"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        ids = [ev["id"] for ev in response.data["results"]]
        self.assertEqual(
            ids,
            [self.near_paid.id, self.mid_free.id, self.far_free.id],
        )
        self.assertNotIn(self.past_free.id, ids)

    def test_filter_by_date_range(self):
        response = self.client.get(
            "/events/",
            {
                "date_from": str(self.near_date),
                "date_to": str(self.mid_date),
            },
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        ids = [ev["id"] for ev in response.data["results"]]
        self.assertEqual(ids, [self.near_paid.id, self.mid_free.id])

    def test_combining_multiple_filters_and_ordering(self):
        response = self.client.get(
            "/events/",
            {
                "search": "django",
                "free": "true",
                "upcoming": "true",
                "date_from": str(self.near_date),
                "date_to": str(self.far_date),
                "ordering": "-date",
            },
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        ids = [ev["id"] for ev in response.data["results"]]
        self.assertEqual(ids, [self.mid_free.id])

    def test_ordering_date_ascending_and_descending(self):
        asc_res = self.client.get("/events/", {"ordering": "date"})
        self.assertEqual(asc_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [ev["id"] for ev in asc_res.data["results"]],
            [
                self.past_free.id,
                self.near_paid.id,
                self.mid_free.id,
                self.far_free.id,
            ],
        )

        desc_res = self.client.get("/events/", {"ordering": "-date"})
        self.assertEqual(desc_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [ev["id"] for ev in desc_res.data["results"]],
            [
                self.far_free.id,
                self.mid_free.id,
                self.near_paid.id,
                self.past_free.id,
            ],
        )

    def test_invalid_filter_values_return_400(self):
        invalid_cases = [
            {"date_from": "not-a-date"},
            {"date_to": "2026-02-30"},
            {"date_from": str(self.far_date), "date_to": str(self.near_date)},
            {"free": "maybe"},
            {"upcoming": "123"},
            {"ordering": "price"},
        ]
        for params in invalid_cases:
            response = self.client.get("/events/", params)
            self.assertEqual(
                response.status_code,
                status.HTTP_400_BAD_REQUEST,
                f"Expected 400 for params={params}, got {response.status_code}",
            )

    def test_filtered_event_list_uses_single_query(self):
        # 2 queries: 1 COUNT(*) + 1 paginated SELECT ... LIMIT/OFFSET
        with self.assertNumQueries(2):
            response = self.client.get(
                "/events/",
                {
                    "search": "python",
                    "free": "true",
                    "upcoming": "true",
                    "ordering": "-date",
                },
            )
            self.assertEqual(response.status_code, status.HTTP_200_OK)


class EventPaginationAPITests(APITestCase):
    def setUp(self):
        self.creator = User.objects.create_user(
            username="page_creator", password="password123"
        )
        today = timezone.localtime(timezone.now()).date()
        self.page_size = settings.REST_FRAMEWORK["PAGE_SIZE"]

        # Create 15 events across multiple dates, including several sharing the
        # exact same date and time to verify deterministic tie-breaking by id.
        self.events = []
        for i in range(15):
            day_offset = (i // 3) + 1  # 3 events per day share the same date
            if i >= 12:
                day_offset = -1  # 3 past events for upcoming=true filter tests
            is_free = i % 2 == 0
            title_prefix = "Python" if i < 10 else "Design"
            ev = Event.objects.create(
                creator=self.creator,
                title=f"{title_prefix} Event {i:02d}",
                description=f"Detailed description for event {i}",
                date=today + timedelta(days=day_offset),
                time=time(10, 0),
                venue=f"Hall {i}",
                capacity=20,
                price=0.00 if is_free else 25.00,
            )
            self.events.append(ev)

    def test_pagination_response_structure(self):
        response = self.client.get("/events/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            set(response.data.keys()),
            {"count", "next", "previous", "results"},
        )
        self.assertEqual(response.data["count"], 15)
        self.assertIsNotNone(response.data["next"])
        self.assertIn("page=2", response.data["next"])
        self.assertIsNone(response.data["previous"])
        self.assertIsInstance(response.data["results"], list)

        # Empty result set still uses paginated structure
        empty_res = self.client.get("/events/", {"search": "no_such_event_xyz"})
        self.assertEqual(empty_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            empty_res.data,
            {"count": 0, "next": None, "previous": None, "results": []},
        )

    def test_pagination_page_size(self):
        page1 = self.client.get("/events/", {"page": 1})
        self.assertEqual(page1.status_code, status.HTTP_200_OK)
        self.assertEqual(len(page1.data["results"]), self.page_size)
        self.assertIsNone(page1.data["previous"])
        self.assertIsNotNone(page1.data["next"])

        page2 = self.client.get("/events/", {"page": 2})
        self.assertEqual(page2.status_code, status.HTTP_200_OK)
        self.assertEqual(len(page2.data["results"]), self.page_size)
        self.assertIsNotNone(page2.data["previous"])
        self.assertIsNotNone(page2.data["next"])

        # 15 total items with page_size=6 -> 3 items on page 3
        expected_last_count = 15 - (2 * self.page_size)
        page3 = self.client.get("/events/", {"page": 3})
        self.assertEqual(page3.status_code, status.HTTP_200_OK)
        self.assertEqual(len(page3.data["results"]), expected_last_count)
        self.assertIsNotNone(page3.data["previous"])
        self.assertIsNone(page3.data["next"])

    def test_no_repeated_items_across_pages_and_deterministic_ordering(self):
        for ordering_param, orm_order in [
            ("date", ("date", "time", "id")),
            ("-date", ("-date", "-time", "-id")),
        ]:
            collected_ids = []
            url = f"/events/?ordering={ordering_param}"
            while url:
                res = self.client.get(url)
                self.assertEqual(res.status_code, status.HTTP_200_OK)
                collected_ids.extend(item["id"] for item in res.data["results"])
                url = res.data["next"]

            expected_ids = list(
                Event.objects.order_by(*orm_order).values_list("id", flat=True)
            )
            self.assertEqual(len(collected_ids), 15)
            self.assertEqual(len(set(collected_ids)), 15)
            self.assertEqual(collected_ids, expected_ids)

    def test_search_and_filters_work_with_pagination(self):
        # Create additional matching events so filtered results span > 1 page (> 6 items)
        today = timezone.localtime(timezone.now()).date()
        for j in range(4):
            Event.objects.create(
                creator=self.creator,
                title=f"Python Extra Free {j}",
                description="Extra upcoming free python session",
                date=today + timedelta(days=10 + j),
                time=time(12, 0),
                venue="Extra Hall",
                capacity=15,
                price=0.00,
            )

        # Matching events:
        # From setUp: i in 0..9 with i % 2 == 0 and day_offset > 0 -> i = 0,2,4,6,8 (5 events)
        # Plus 4 extra events = 9 matching events total
        params = {
            "search": "python",
            "free": "true",
            "upcoming": "true",
            "ordering": "-date",
        }
        page1 = self.client.get("/events/", {**params, "page": 1})
        self.assertEqual(page1.status_code, status.HTTP_200_OK)
        self.assertEqual(page1.data["count"], 9)
        self.assertEqual(len(page1.data["results"]), self.page_size)
        self.assertIsNone(page1.data["previous"])
        self.assertIsNotNone(page1.data["next"])
        self.assertIn("search=python", page1.data["next"])
        self.assertIn("free=true", page1.data["next"])
        self.assertIn("upcoming=true", page1.data["next"])
        self.assertIn("ordering=-date", page1.data["next"])
        self.assertIn("page=2", page1.data["next"])

        page2 = self.client.get(page1.data["next"])
        self.assertEqual(page2.status_code, status.HTTP_200_OK)
        self.assertEqual(page2.data["count"], 9)
        self.assertEqual(len(page2.data["results"]), 9 - self.page_size)
        self.assertIsNone(page2.data["next"])
        self.assertIsNotNone(page2.data["previous"])

        page1_ids = [item["id"] for item in page1.data["results"]]
        page2_ids = [item["id"] for item in page2.data["results"]]
        self.assertEqual(len(set(page1_ids) & set(page2_ids)), 0)
        self.assertEqual(len(page1_ids) + len(page2_ids), 9)

        for item in page1.data["results"] + page2.data["results"]:
            self.assertIn("python", item["title"].lower())
            self.assertEqual(float(item["price"]), 0.0)
            self.assertGreater(item["date"], str(today))

    def test_invalid_page_numbers_return_404(self):
        for bad_page in ["0", "-1", "abc", "999"]:
            response = self.client.get("/events/", {"page": bad_page})
            self.assertEqual(
                response.status_code,
                status.HTTP_404_NOT_FOUND,
                f"Expected 404 for page={bad_page}, got {response.status_code}",
            )








import base64
import importlib
from urllib.parse import unquote

from django.apps import apps
from django.db import IntegrityError, connection as db_connection

from events.models import Ticket


class TicketAPITests(APITestCase):
    MY_TICKETS_URL = "/events/my-tickets/"
    REGISTER_URL = "/events/register/"

    def setUp(self):
        self.user1 = User.objects.create_user(
            username="ticket_user1",
            email="ticket_user1@example.com",
            password="password123",
        )
        self.user2 = User.objects.create_user(
            username="ticket_user2",
            email="ticket_user2@example.com",
            password="password123",
        )
        tomorrow = timezone.now().date() + timedelta(days=2)
        self.event = Event.objects.create(
            creator=self.user1,
            title="QR Ticket Event",
            description="Event with QR tickets",
            date=tomorrow,
            time=time(14, 0),
            venue="Grand Hall",
            capacity=10,
            price=0.00,
        )

    def _decode_qr_svg(self, data_uri):
        self.assertTrue(data_uri.startswith("data:image/svg+xml"))
        if ";base64," in data_uri:
            encoded = data_uri.split(";base64,", 1)[1]
            return base64.b64decode(encoded).decode("utf-8")
        return unquote(data_uri.split(",", 1)[1])

    def test_register_creates_ticket_with_unique_token_in_same_transaction(self):
        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            self.REGISTER_URL,
            {"event": self.event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

        registration = Registration.objects.get(user=self.user1, event=self.event)
        ticket = Ticket.objects.get(registration=registration)
        self.assertEqual(ticket.user, self.user1)
        self.assertEqual(ticket.event, self.event)
        self.assertEqual(ticket.status, Ticket.Status.VALID)
        self.assertGreaterEqual(len(ticket.token), 32)
        self.assertIsNone(ticket.cancelled_at)

    def test_data_migration_backfills_existing_registrations_without_duplicates(self):
        reg = Registration.objects.create(user=self.user1, event=self.event)
        self.assertFalse(Ticket.objects.filter(registration=reg).exists())

        migration_module = importlib.import_module(
            "events.migrations.0007_backfill_tickets"
        )
        backfill = migration_module.backfill_tickets_for_existing_registrations

        # Run once to backfill, then again to verify idempotency.
        backfill(apps, None)
        backfill(apps, None)

        tickets = Ticket.objects.filter(registration=reg)
        self.assertEqual(tickets.count(), 1)
        ticket = tickets.first()
        self.assertEqual(ticket.user_id, self.user1.id)
        self.assertEqual(ticket.event_id, self.event.id)
        self.assertEqual(ticket.status, Ticket.Status.VALID)
        self.assertGreaterEqual(len(ticket.token), 32)

    def test_prevent_duplicate_tickets_at_db_and_api_levels(self):
        reg = Registration.objects.create(user=self.user1, event=self.event)
        Ticket.objects.create(registration=reg, user=self.user1, event=self.event)

        # Duplicate valid ticket for same user + event must fail
        with self.assertRaises(IntegrityError):
            with db_connection.cursor():
                from django.db import transaction

                with transaction.atomic():
                    Ticket.objects.create(
                        registration=None,
                        user=self.user1,
                        event=self.event,
                        status=Ticket.Status.VALID,
                    )

        # Duplicate registration via API must also fail without adding a second ticket
        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.REGISTER_URL,
            {"event": self.event.id},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            Ticket.objects.filter(user=self.user1, event=self.event).count(), 1
        )

    def test_my_tickets_requires_authentication(self):
        response = self.client.get(self.MY_TICKETS_URL)
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_my_tickets_returns_only_logged_in_users_tickets(self):
        reg1 = Registration.objects.create(user=self.user1, event=self.event)
        ticket1 = Ticket.objects.create(
            registration=reg1, user=self.user1, event=self.event
        )
        reg2 = Registration.objects.create(user=self.user2, event=self.event)
        ticket2 = Ticket.objects.create(
            registration=reg2, user=self.user2, event=self.event
        )

        self.client.force_authenticate(user=self.user1)
        response = self.client.get(self.MY_TICKETS_URL)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data), 1)
        item = response.data[0]
        self.assertEqual(item["id"], ticket1.id)
        self.assertEqual(item["token"], ticket1.token)
        self.assertNotEqual(item["token"], ticket2.token)
        self.assertTrue(item["is_valid"])
        self.assertEqual(item["event_title"], self.event.title)
        self.assertEqual(item["event_venue"], self.event.venue)
        self.assertIsNotNone(item["qr_code"])

    def test_qr_code_encodes_only_token_with_no_personal_data(self):
        import segno
        from events.serializers import generate_ticket_qr_data_uri

        reg = Registration.objects.create(user=self.user1, event=self.event)
        ticket = Ticket.objects.create(
            registration=reg, user=self.user1, event=self.event
        )

        # Verify QR generator encodes the exact opaque token and nothing else
        expected_svg = segno.make(ticket.token, error="m").svg_data_uri(
            scale=6, border=4, dark="#000000", light="#FFFFFF"
        )
        actual_uri = generate_ticket_qr_data_uri(ticket.token)
        self.assertEqual(actual_uri, expected_svg)

        self.client.force_authenticate(user=self.user1)
        response = self.client.get(self.MY_TICKETS_URL)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        item = response.data[0]
        self.assertEqual(item["qr_code"], expected_svg)

        # Ensure no personal data appears in the serialized ticket or SVG markup
        svg_text = self._decode_qr_svg(item["qr_code"])
        for sensitive in [self.user1.username, self.user1.email]:
            self.assertNotIn(sensitive, svg_text)
            self.assertNotIn(sensitive, str(item))

    def test_cancel_registration_invalidates_ticket_and_allows_reregister(self):
        self.client.force_authenticate(user=self.user1)
        reg_res = self.client.post(
            self.REGISTER_URL,
            {"event": self.event.id},
            format="json",
        )
        self.assertEqual(reg_res.status_code, status.HTTP_201_CREATED)
        reg_id = reg_res.data["id"]
        old_ticket = Ticket.objects.get(registration_id=reg_id)

        cancel_res = self.client.delete(f"/events/registrations/{reg_id}/")
        self.assertEqual(cancel_res.status_code, status.HTTP_204_NO_CONTENT)

        old_ticket.refresh_from_db()
        self.assertEqual(old_ticket.status, Ticket.Status.CANCELLED)
        self.assertIsNone(old_ticket.registration_id)
        self.assertIsNotNone(old_ticket.cancelled_at)

        # Cancelled ticket in My Tickets reports invalid and omits QR code
        list_res = self.client.get(self.MY_TICKETS_URL)
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(list_res.data), 1)
        self.assertFalse(list_res.data[0]["is_valid"])
        self.assertEqual(list_res.data[0]["status"], Ticket.Status.CANCELLED)
        self.assertIsNone(list_res.data[0]["qr_code"])

        # Re-registering issues a brand-new valid ticket with a different token
        rereg_res = self.client.post(
            self.REGISTER_URL,
            {"event": self.event.id},
            format="json",
        )
        self.assertEqual(rereg_res.status_code, status.HTTP_201_CREATED)
        new_ticket = Ticket.objects.get(registration_id=rereg_res.data["id"])
        self.assertEqual(new_ticket.status, Ticket.Status.VALID)
        self.assertNotEqual(new_ticket.token, old_ticket.token)

    def test_my_tickets_constant_query_count_no_n_plus_one(self):
        tomorrow = timezone.now().date() + timedelta(days=5)
        reg1 = Registration.objects.create(user=self.user1, event=self.event)
        Ticket.objects.create(registration=reg1, user=self.user1, event=self.event)

        self.client.force_authenticate(user=self.user1)
        with self.assertNumQueries(1):
            res1 = self.client.get(self.MY_TICKETS_URL)
            self.assertEqual(res1.status_code, status.HTTP_200_OK)
            self.assertEqual(len(res1.data), 1)

        for i in range(8):
            ev = Event.objects.create(
                creator=self.user1,
                title=f"Scale Event {i}",
                description="desc",
                date=tomorrow,
                time=time(10, 0),
                venue="Hall",
                capacity=10,
                price=0.00,
            )
            reg = Registration.objects.create(user=self.user1, event=ev)
            Ticket.objects.create(registration=reg, user=self.user1, event=ev)

        with self.assertNumQueries(1):
            res2 = self.client.get(self.MY_TICKETS_URL)
            self.assertEqual(res2.status_code, status.HTTP_200_OK)
            self.assertEqual(len(res2.data), 9)


class TicketCheckInAPITests(APITestCase):
    CHECK_IN_URL = "/events/tickets/check-in/"

    def setUp(self):
        self.organizer = User.objects.create_user(
            username="event_organizer",
            email="organizer@example.com",
            password="password123",
        )
        self.other_organizer = User.objects.create_user(
            username="other_organizer",
            email="other@example.com",
            password="password123",
        )
        self.attendee = User.objects.create_user(
            username="event_attendee",
            email="attendee@example.com",
            password="password123",
        )
        tomorrow = timezone.now().date() + timedelta(days=2)
        self.event = Event.objects.create(
            creator=self.organizer,
            title="Tech Summit",
            description="Main conference",
            date=tomorrow,
            time=time(10, 0),
            venue="Auditorium A",
            capacity=50,
            price=0.00,
        )
        self.second_event = Event.objects.create(
            creator=self.organizer,
            title="Design Workshop",
            description="Afternoon session",
            date=tomorrow,
            time=time(15, 0),
            venue="Room B",
            capacity=20,
            price=0.00,
        )
        self.registration = Registration.objects.create(
            user=self.attendee,
            event=self.event,
        )
        self.ticket = Ticket.objects.create(
            registration=self.registration,
            user=self.attendee,
            event=self.event,
        )

    def test_check_in_unauthenticated_returns_401(self):
        response = self.client.post(
            self.CHECK_IN_URL,
            {"token": self.ticket.token},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.ticket.refresh_from_db()
        self.assertIsNone(self.ticket.checked_in_at)

    def test_check_in_valid_ticket_succeeds(self):
        self.client.force_authenticate(user=self.organizer)
        response = self.client.post(
            self.CHECK_IN_URL,
            {"token": self.ticket.token},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["status"], "checked_in")
        self.assertEqual(response.data["ticket"]["id"], self.ticket.id)
        self.assertEqual(response.data["ticket"]["event_id"], self.event.id)
        self.assertEqual(response.data["ticket"]["event_title"], self.event.title)
        self.assertEqual(
            response.data["ticket"]["attendee_username"], self.attendee.username
        )
        self.assertIsNotNone(response.data["checked_in_at"])

        self.ticket.refresh_from_db()
        self.assertIsNotNone(self.ticket.checked_in_at)
        self.assertEqual(self.ticket.checked_in_by, self.organizer)

    def test_check_in_invalid_token_returns_404(self):
        self.client.force_authenticate(user=self.organizer)
        response = self.client.post(
            self.CHECK_IN_URL,
            {"token": "nonexistent-invalid-token-12345"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(response.data["status"], "invalid_ticket")

    def test_check_in_blank_token_returns_400(self):
        self.client.force_authenticate(user=self.organizer)
        response = self.client.post(
            self.CHECK_IN_URL,
            {"token": "   "},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_check_in_cancelled_ticket_returns_400(self):
        self.ticket.status = Ticket.Status.CANCELLED
        self.ticket.cancelled_at = timezone.now()
        self.ticket.registration = None
        self.ticket.save()

        self.client.force_authenticate(user=self.organizer)
        response = self.client.post(
            self.CHECK_IN_URL,
            {"token": self.ticket.token},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["status"], "invalid_ticket")
        self.ticket.refresh_from_db()
        self.assertIsNone(self.ticket.checked_in_at)

    def test_check_in_wrong_organizer_returns_403(self):
        self.client.force_authenticate(user=self.other_organizer)
        response = self.client.post(
            self.CHECK_IN_URL,
            {"token": self.ticket.token},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.ticket.refresh_from_db()
        self.assertIsNone(self.ticket.checked_in_at)
        self.assertIsNone(self.ticket.checked_in_by)

    def test_check_in_attendee_cannot_check_in_own_ticket(self):
        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.CHECK_IN_URL,
            {"token": self.ticket.token},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.ticket.refresh_from_db()
        self.assertIsNone(self.ticket.checked_in_at)

    def test_check_in_ticket_for_wrong_event_returns_400(self):
        self.client.force_authenticate(user=self.organizer)
        response = self.client.post(
            self.CHECK_IN_URL,
            {"token": self.ticket.token, "event": self.second_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["status"], "wrong_event")
        self.ticket.refresh_from_db()
        self.assertIsNone(self.ticket.checked_in_at)

    def test_check_in_repeated_scan_returns_409(self):
        self.client.force_authenticate(user=self.organizer)
        first = self.client.post(
            self.CHECK_IN_URL,
            {"token": self.ticket.token},
            format="json",
        )
        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.ticket.refresh_from_db()
        first_checked_in_at = self.ticket.checked_in_at

        second = self.client.post(
            self.CHECK_IN_URL,
            {"token": self.ticket.token},
            format="json",
        )
        self.assertEqual(second.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(second.data["status"], "already_checked_in")
        self.ticket.refresh_from_db()
        self.assertEqual(self.ticket.checked_in_at, first_checked_in_at)


class TicketCheckInConcurrencyTests(APITransactionTestCase):
    CHECK_IN_URL = "/events/tickets/check-in/"

    def setUp(self):
        self.organizer = User.objects.create_user(
            username="concurrent_org", password="password123"
        )
        self.attendee = User.objects.create_user(
            username="concurrent_att", password="password123"
        )
        tomorrow = timezone.now().date() + timedelta(days=2)
        self.event = Event.objects.create(
            creator=self.organizer,
            title="Concurrent Check-In Event",
            description="Atomic check-in test",
            date=tomorrow,
            time=time(11, 0),
            venue="Main Hall",
            capacity=100,
            price=0.00,
        )
        self.registration = Registration.objects.create(
            user=self.attendee,
            event=self.event,
        )
        self.ticket = Ticket.objects.create(
            registration=self.registration,
            user=self.attendee,
            event=self.event,
        )

    def test_concurrent_check_in_allows_only_one_success(self):
        """
        Ten threads scan the same ticket concurrently.
        Exactly one must succeed with 200 OK, and all 9 others must receive
        409 Conflict ('already_checked_in').
        """
        thread_count = 10
        results = []
        results_lock = threading.Lock()
        barrier = threading.Barrier(thread_count)

        def scan_ticket():
            try:
                from rest_framework.test import APIClient

                client = APIClient()
                client.force_authenticate(user=self.organizer)
                barrier.wait(timeout=10)

                response = client.post(
                    self.CHECK_IN_URL,
                    {"token": self.ticket.token},
                    format="json",
                )
                with results_lock:
                    results.append((response.status_code, response.data.get("status")))
            finally:
                connection.close()

        threads = [threading.Thread(target=scan_ticket) for _ in range(thread_count)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        status_codes = [r[0] for r in results]
        self.assertEqual(len(results), thread_count)
        self.assertEqual(
            status_codes.count(status.HTTP_200_OK),
            1,
            f"Expected 1 success, got {status_codes}",
        )
        self.assertEqual(
            status_codes.count(status.HTTP_409_CONFLICT),
            thread_count - 1,
            f"Expected {thread_count - 1} conflicts, got {status_codes}",
        )
        self.ticket.refresh_from_db()
        self.assertIsNotNone(self.ticket.checked_in_at)
        self.assertEqual(self.ticket.checked_in_by, self.organizer)


class RegistrationConfirmationEmailTests(APITestCase):
    REGISTER_URL = "/events/register/"

    def setUp(self):
        self.organizer = User.objects.create_user(
            username="email_organizer",
            email="org@example.com",
            password="password123",
        )
        self.attendee = User.objects.create_user(
            username="email_attendee",
            email="attendee@example.com",
            password="password123",
        )
        tomorrow = timezone.now().date() + timedelta(days=3)
        self.event = Event.objects.create(
            creator=self.organizer,
            title="Cloud Architecture Meetup",
            description="Evening technical session",
            date=tomorrow,
            time=time(18, 30),
            venue="Innovation Hub",
            capacity=20,
            price=0.00,
        )

    @override_settings(
        RESEND_API_KEY="re_test_secret_key",
        RESEND_FROM_EMAIL="EventHub <noreply@eventhub.test>",
    )
    @patch("events.email._post_resend_email", return_value=200)
    def test_successful_registration_triggers_one_confirmation_email(self, mock_post):
        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.REGISTER_URL,
            {"event": self.event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        mock_post.assert_called_once()

        payload, api_key = mock_post.call_args[0]
        self.assertEqual(api_key, "re_test_secret_key")
        self.assertEqual(payload["from"], "EventHub <noreply@eventhub.test>")
        self.assertEqual(payload["to"], ["attendee@example.com"])
        self.assertIn(self.event.title, payload["subject"])
        self.assertIn(self.event.venue, payload["text"])

        registration = Registration.objects.get(
            user=self.attendee, event=self.event
        )
        self.assertIsNotNone(registration.confirmation_email_sent_at)

    @override_settings(
        RESEND_API_KEY="re_test_secret_key",
        RESEND_FROM_EMAIL="EventHub <noreply@eventhub.test>",
    )
    @patch("events.email._post_resend_email", return_value=200)
    def test_duplicate_email_trigger_is_prevented(self, mock_post):
        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.REGISTER_URL,
            {"event": self.event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(mock_post.call_count, 1)

        registration = Registration.objects.get(
            user=self.attendee, event=self.event
        )
        sent_second = send_registration_confirmation_email(registration)
        self.assertFalse(sent_second)
        self.assertEqual(mock_post.call_count, 1)

    @override_settings(
        RESEND_API_KEY="re_test_secret_key_should_not_leak",
        RESEND_FROM_EMAIL="EventHub <noreply@eventhub.test>",
    )
    @patch(
        "events.email._post_resend_email",
        side_effect=urllib.error.URLError("network down"),
    )
    def test_email_delivery_failure_does_not_fail_registration(self, mock_post):
        self.client.force_authenticate(user=self.attendee)
        with self.assertLogs("events.email", level="ERROR") as logs:
            response = self.client.post(
                self.REGISTER_URL,
                {"event": self.event.id},
                format="json",
            )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertTrue(
            Registration.objects.filter(user=self.attendee, event=self.event).exists()
        )
        mock_post.assert_called_once()
        joined_logs = "\n".join(logs.output)
        self.assertNotIn("re_test_secret_key_should_not_leak", joined_logs)

    @override_settings(RESEND_API_KEY="")
    @patch("events.email._post_resend_email")
    def test_missing_api_key_skips_email_without_failing_registration(self, mock_post):
        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.REGISTER_URL,
            {"event": self.event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        mock_post.assert_not_called()


class OrganizerDashboardAPITests(APITestCase):
    DASHBOARD_URL = "/events/organizer/dashboard/"

    def setUp(self):
        self.organizer = User.objects.create_user(
            username="dash_organizer", password="password123"
        )
        self.other_organizer = User.objects.create_user(
            username="other_dash_organizer", password="password123"
        )
        self.attendee1 = User.objects.create_user(
            username="dash_att1", password="password123"
        )
        self.attendee2 = User.objects.create_user(
            username="dash_att2", password="password123"
        )
        self.attendee3 = User.objects.create_user(
            username="dash_att3", password="password123"
        )

        tomorrow = timezone.now().date() + timedelta(days=2)
        self.event1 = Event.objects.create(
            creator=self.organizer,
            title="Organizer Event One",
            description="First event",
            date=tomorrow,
            time=time(10, 0),
            venue="Hall A",
            capacity=10,
            price=0.00,
        )
        self.event2 = Event.objects.create(
            creator=self.organizer,
            title="Organizer Event Two",
            description="Second event",
            date=tomorrow + timedelta(days=1),
            time=time(14, 0),
            venue="Hall B",
            capacity=5,
            price=0.00,
        )
        self.other_event = Event.objects.create(
            creator=self.other_organizer,
            title="Other Organizer Event",
            description="Isolated event",
            date=tomorrow,
            time=time(16, 0),
            venue="Hall C",
            capacity=20,
            price=0.00,
        )

        Registration.objects.create(user=self.attendee1, event=self.event1)
        Registration.objects.create(user=self.attendee2, event=self.event1)
        Registration.objects.create(user=self.attendee1, event=self.event2)
        Registration.objects.create(user=self.attendee3, event=self.other_event)

    def test_dashboard_requires_authentication(self):
        response = self.client.get(self.DASHBOARD_URL)
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_dashboard_aggregates_and_isolates_organizer_data(self):
        self.client.force_authenticate(user=self.organizer)
        with self.assertNumQueries(1):
            response = self.client.get(self.DASHBOARD_URL)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["total_events"], 2)
        self.assertEqual(response.data["total_registrations"], 3)

        events_by_id = {ev["id"]: ev for ev in response.data["events"]}
        self.assertEqual(set(events_by_id.keys()), {self.event1.id, self.event2.id})
        self.assertNotIn(self.other_event.id, events_by_id)

        self.assertEqual(events_by_id[self.event1.id]["registered_count"], 2)
        self.assertEqual(events_by_id[self.event1.id]["spots_left"], 8)
        self.assertEqual(events_by_id[self.event2.id]["registered_count"], 1)
        self.assertEqual(events_by_id[self.event2.id]["spots_left"], 4)

    def test_dashboard_empty_state_for_user_without_events(self):
        self.client.force_authenticate(user=self.attendee1)
        response = self.client.get(self.DASHBOARD_URL)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["total_events"], 0)
        self.assertEqual(response.data["total_registrations"], 0)
        self.assertEqual(response.data["events"], [])


@override_settings(
    RAZORPAY_KEY_ID="rzp_test_key_id",
    RAZORPAY_KEY_SECRET="rzp_test_key_secret",
    SEAT_HOLD_MINUTES=10,
)
class PaymentAPITests(APITestCase):
    CREATE_ORDER_URL = "/events/payments/create-order/"
    VERIFY_URL = "/events/payments/verify/"

    def setUp(self):
        self.organizer = User.objects.create_user(
            username="pay_organizer",
            email="pay_org@example.com",
            password="password123",
        )
        self.attendee = User.objects.create_user(
            username="pay_attendee",
            email="pay_att@example.com",
            password="password123",
        )
        self.other_user = User.objects.create_user(
            username="pay_other",
            email="pay_other@example.com",
            password="password123",
        )

        tomorrow = timezone.now().date() + timedelta(days=2)
        yesterday = timezone.now().date() - timedelta(days=1)

        self.paid_event = Event.objects.create(
            creator=self.organizer,
            title="Paid Tech Summit",
            description="Full-day paid conference",
            date=tomorrow,
            time=time(10, 0),
            venue="Grand Auditorium",
            capacity=2,
            price=Decimal("499.00"),
        )
        self.single_seat_paid_event = Event.objects.create(
            creator=self.organizer,
            title="VIP Workshop",
            description="Single-seat paid workshop",
            date=tomorrow,
            time=time(14, 0),
            venue="Room 101",
            capacity=1,
            price=Decimal("250.00"),
        )
        self.free_event = Event.objects.create(
            creator=self.organizer,
            title="Free Community Meetup",
            description="Open meetup",
            date=tomorrow,
            time=time(18, 0),
            venue="Community Hall",
            capacity=10,
            price=Decimal("0.00"),
        )
        self.past_paid_event = Event.objects.create(
            creator=self.organizer,
            title="Past Paid Event",
            description="Already started",
            date=yesterday,
            time=time(10, 0),
            venue="Old Hall",
            capacity=10,
            price=Decimal("199.00"),
        )

    def _mock_razorpay_client(
        self,
        order_id="order_test_001",
        payment_id="pay_test_001",
        amount=49900,
        currency="INR",
        payment_status="captured",
        signature_error=False,
    ):
        client = MagicMock()
        client.order.create.return_value = {"id": order_id}
        if signature_error:
            client.utility.verify_payment_signature.side_effect = (
                razorpay.errors.SignatureVerificationError("Invalid signature")
            )
        else:
            client.utility.verify_payment_signature.return_value = None
        client.payment.fetch.return_value = {
            "id": payment_id,
            "order_id": order_id,
            "amount": amount,
            "currency": currency,
            "status": payment_status,
        }
        return client

    def _create_pending_payment(
        self,
        user=None,
        event=None,
        order_id="order_pending_001",
        expires_delta=timedelta(minutes=10),
    ):
        target_user = user or self.attendee
        target_event = event or self.paid_event
        amount_paise = int(target_event.price * Decimal("100"))
        return Payment.objects.create(
            user=target_user,
            event=target_event,
            event_title_snapshot=target_event.title,
            amount=target_event.price,
            amount_paise=amount_paise,
            currency="INR",
            razorpay_order_id=order_id,
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + expires_delta,
        )

    # 1. Successful payment order creation
    @patch("events.views.get_razorpay_client")
    def test_create_payment_order_success(self, mock_get_client):
        mock_client = self._mock_razorpay_client(order_id="order_success_123")
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.attendee)
        before = timezone.now()
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["order_id"], "order_success_123")
        self.assertEqual(response.data["amount"], 49900)
        self.assertEqual(response.data["amount_rupees"], "499.00")
        self.assertEqual(response.data["currency"], "INR")
        self.assertEqual(response.data["key_id"], "rzp_test_key_id")
        self.assertFalse(response.data["reused"])

        mock_client.order.create.assert_called_once()
        order_payload = mock_client.order.create.call_args.kwargs["data"]
        self.assertEqual(order_payload["amount"], 49900)
        self.assertEqual(order_payload["currency"], "INR")
        self.assertEqual(order_payload["payment_capture"], 1)

        payment = Payment.objects.get(razorpay_order_id="order_success_123")
        self.assertEqual(payment.user, self.attendee)
        self.assertEqual(payment.event, self.paid_event)
        self.assertEqual(payment.status, Payment.Status.PENDING)
        self.assertEqual(payment.amount, Decimal("499.00"))
        self.assertEqual(payment.amount_paise, 49900)
        self.assertGreater(payment.expires_at, before + timedelta(minutes=9))

    # 2. Unauthorized order creation
    def test_create_payment_order_requires_authentication(self):
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(Payment.objects.count(), 0)

    # 3. Invalid event (non-existent, free, or already started)
    def test_create_payment_order_invalid_events(self):
        self.client.force_authenticate(user=self.attendee)

        missing_res = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": 999999},
            format="json",
        )
        self.assertEqual(missing_res.status_code, status.HTTP_400_BAD_REQUEST)

        free_res = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.free_event.id},
            format="json",
        )
        self.assertEqual(free_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("free", str(free_res.data).lower())

        past_res = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.past_paid_event.id},
            format="json",
        )
        self.assertEqual(past_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("already started", str(past_res.data).lower())
        self.assertEqual(Payment.objects.count(), 0)

    # 4. Full event with no available seats (by registration or active hold)
    @patch("events.views.get_razorpay_client")
    def test_create_payment_order_full_event_rejected(self, mock_get_client):
        Registration.objects.create(
            user=self.other_user, event=self.single_seat_paid_event
        )
        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.single_seat_paid_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("full", str(response.data).lower())
        mock_get_client.assert_not_called()

    @patch("events.views.get_razorpay_client")
    def test_create_payment_order_blocked_by_other_users_active_hold(
        self, mock_get_client
    ):
        self._create_pending_payment(
            user=self.other_user,
            event=self.single_seat_paid_event,
            order_id="order_hold_other",
            expires_delta=timedelta(minutes=5),
        )
        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.single_seat_paid_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("full", str(response.data).lower())
        mock_get_client.assert_not_called()

    # 5. Amount calculated from database event price, ignoring frontend-supplied amount
    @patch("events.views.get_razorpay_client")
    def test_create_payment_order_ignores_client_supplied_amount(
        self, mock_get_client
    ):
        mock_client = self._mock_razorpay_client(order_id="order_tamper_test")
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {
                "event": self.paid_event.id,
                "amount": 1,
                "amount_paise": 100,
                "price": "0.01",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["amount"], 49900)
        self.assertEqual(response.data["amount_rupees"], "499.00")
        order_payload = mock_client.order.create.call_args.kwargs["data"]
        self.assertEqual(order_payload["amount"], 49900)

    # 6. Invalid HMAC signature
    @patch("events.views.get_razorpay_client")
    def test_verify_payment_invalid_signature_rejected(self, mock_get_client):
        payment = self._create_pending_payment(order_id="order_bad_sig")
        mock_client = self._mock_razorpay_client(
            order_id="order_bad_sig", signature_error=True
        )
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_bad_sig",
                "razorpay_payment_id": "pay_bad_sig",
                "razorpay_signature": "tampered_sig",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.PENDING)
        self.assertFalse(
            Registration.objects.filter(
                user=self.attendee, event=self.paid_event
            ).exists()
        )
        self.assertEqual(Ticket.objects.count(), 0)

    # 7. Wrong Razorpay order ID (unknown, another user's, or mismatched in fetch)
    @patch("events.views.get_razorpay_client")
    def test_verify_payment_wrong_order_id(self, mock_get_client):
        self._create_pending_payment(
            user=self.other_user, order_id="order_belongs_to_other"
        )
        self._create_pending_payment(
            user=self.attendee, order_id="order_mine"
        )

        self.client.force_authenticate(user=self.attendee)
        missing_res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_nonexistent",
                "razorpay_payment_id": "pay_123",
                "razorpay_signature": "sig_123",
            },
            format="json",
        )
        self.assertEqual(missing_res.status_code, status.HTTP_404_NOT_FOUND)

        other_res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_belongs_to_other",
                "razorpay_payment_id": "pay_123",
                "razorpay_signature": "sig_123",
            },
            format="json",
        )
        self.assertEqual(other_res.status_code, status.HTTP_404_NOT_FOUND)

        mock_client = self._mock_razorpay_client(order_id="order_different_from_razorpay")
        mock_get_client.return_value = mock_client
        mismatch_res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_mine",
                "razorpay_payment_id": "pay_123",
                "razorpay_signature": "sig_123",
            },
            format="json",
        )
        self.assertEqual(mismatch_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("order", str(mismatch_res.data).lower())

    # 8. Wrong payment amount or currency
    @patch("events.views.get_razorpay_client")
    def test_verify_payment_wrong_amount_or_currency_rejected(self, mock_get_client):
        payment = self._create_pending_payment(order_id="order_amt_curr")
        self.client.force_authenticate(user=self.attendee)

        # Wrong amount
        mock_get_client.return_value = self._mock_razorpay_client(
            order_id="order_amt_curr",
            payment_id="pay_wrong_amt",
            amount=100,
            currency="INR",
        )
        amt_res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_amt_curr",
                "razorpay_payment_id": "pay_wrong_amt",
                "razorpay_signature": "sig_ok",
            },
            format="json",
        )
        self.assertEqual(amt_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("amount", str(amt_res.data).lower())

        # Wrong currency
        mock_get_client.return_value = self._mock_razorpay_client(
            order_id="order_amt_curr",
            payment_id="pay_wrong_curr",
            amount=49900,
            currency="USD",
        )
        curr_res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_amt_curr",
                "razorpay_payment_id": "pay_wrong_curr",
                "razorpay_signature": "sig_ok",
            },
            format="json",
        )
        self.assertEqual(curr_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("currency", str(curr_res.data).lower())

        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.PENDING)
        self.assertEqual(Registration.objects.count(), 0)
        self.assertEqual(Ticket.objects.count(), 0)

    # 9 & 12. Duplicate payment verification & no duplicate registration/QR ticket
    @patch("events.views.send_registration_confirmation_email")
    @patch("events.views.get_razorpay_client")
    def test_duplicate_payment_verification_is_idempotent_with_single_registration_and_ticket(
        self, mock_get_client, mock_send_email
    ):
        payment = self._create_pending_payment(order_id="order_dup_verify")
        mock_get_client.return_value = self._mock_razorpay_client(
            order_id="order_dup_verify",
            payment_id="pay_dup_verify",
            amount=49900,
        )

        self.client.force_authenticate(user=self.attendee)
        payload = {
            "razorpay_order_id": "order_dup_verify",
            "razorpay_payment_id": "pay_dup_verify",
            "razorpay_signature": "sig_dup_verify",
        }

        with self.captureOnCommitCallbacks(execute=True):
            res1 = self.client.post(self.VERIFY_URL, payload, format="json")

        self.assertEqual(res1.status_code, status.HTTP_200_OK)
        self.assertFalse(res1.data["already_verified"])
        self.assertEqual(res1.data["status"], Payment.Status.COMPLETED)
        mock_send_email.assert_called_once()

        # Second verification with same payment_id returns 200 idempotently
        res2 = self.client.post(self.VERIFY_URL, payload, format="json")
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertTrue(res2.data["already_verified"])
        self.assertEqual(res2.data["status"], Payment.Status.COMPLETED)

        # Different payment_id for an already-completed order is rejected
        mock_get_client.return_value = self._mock_razorpay_client(
            order_id="order_dup_verify",
            payment_id="pay_other_id",
            amount=49900,
        )
        res3 = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_dup_verify",
                "razorpay_payment_id": "pay_other_id",
                "razorpay_signature": "sig_other",
            },
            format="json",
        )
        self.assertEqual(res3.status_code, status.HTTP_400_BAD_REQUEST)

        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.COMPLETED)
        self.assertEqual(
            Registration.objects.filter(
                user=self.attendee, event=self.paid_event
            ).count(),
            1,
        )
        self.assertEqual(
            Ticket.objects.filter(
                user=self.attendee, event=self.paid_event, status=Ticket.Status.VALID
            ).count(),
            1,
        )

    # 10. Expired seat hold is released and allows another user to claim the seat
    @patch("events.views.get_razorpay_client")
    def test_expired_seat_hold_is_released_for_new_order(self, mock_get_client):
        expired_hold = self._create_pending_payment(
            user=self.other_user,
            event=self.single_seat_paid_event,
            order_id="order_expired_hold",
            expires_delta=timedelta(minutes=-2),
        )
        mock_get_client.return_value = self._mock_razorpay_client(
            order_id="order_new_after_expiry",
            amount=25000,
        )

        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.single_seat_paid_event.id},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        expired_hold.refresh_from_db()
        self.assertEqual(expired_hold.status, Payment.Status.EXPIRED)

    # 11. Late successful payment when capacity is full -> needs_review, no oversell
    @patch("events.views.get_razorpay_client")
    def test_late_payment_after_hold_expiry_when_full_records_needs_review(
        self, mock_get_client
    ):
        expired_hold = self._create_pending_payment(
            user=self.attendee,
            event=self.single_seat_paid_event,
            order_id="order_late_full",
            expires_delta=timedelta(minutes=-5),
        )
        Registration.objects.create(
            user=self.other_user, event=self.single_seat_paid_event
        )
        mock_get_client.return_value = self._mock_razorpay_client(
            order_id="order_late_full",
            payment_id="pay_late_full",
            amount=25000,
        )

        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_late_full",
                "razorpay_payment_id": "pay_late_full",
                "razorpay_signature": "sig_late_full",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data["status"], Payment.Status.NEEDS_REVIEW)

        expired_hold.refresh_from_db()
        self.assertEqual(expired_hold.status, Payment.Status.NEEDS_REVIEW)
        self.assertEqual(expired_hold.razorpay_payment_id, "pay_late_full")
        self.assertIsNotNone(expired_hold.verified_at)
        self.assertTrue(expired_hold.review_reason)
        self.assertEqual(
            Registration.objects.filter(event=self.single_seat_paid_event).count(),
            1,
        )
        self.assertFalse(
            Ticket.objects.filter(
                user=self.attendee, event=self.single_seat_paid_event
            ).exists()
        )

    # 12 (extra). Late second payment when user is already registered -> needs_review, no duplicate
    @patch("events.views.get_razorpay_client")
    def test_verify_payment_when_user_already_registered_records_needs_review(
        self, mock_get_client
    ):
        existing_reg = Registration.objects.create(
            user=self.attendee, event=self.paid_event
        )
        Ticket.objects.create(
            registration=existing_reg, user=self.attendee, event=self.paid_event
        )
        second_payment = self._create_pending_payment(
            user=self.attendee,
            event=self.paid_event,
            order_id="order_already_reg",
        )
        mock_get_client.return_value = self._mock_razorpay_client(
            order_id="order_already_reg",
            payment_id="pay_already_reg",
            amount=49900,
        )

        self.client.force_authenticate(user=self.attendee)
        response = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_already_reg",
                "razorpay_payment_id": "pay_already_reg",
                "razorpay_signature": "sig_already_reg",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data["status"], Payment.Status.NEEDS_REVIEW)
        second_payment.refresh_from_db()
        self.assertEqual(second_payment.status, Payment.Status.NEEDS_REVIEW)
        self.assertEqual(
            Registration.objects.filter(
                user=self.attendee, event=self.paid_event
            ).count(),
            1,
        )
        self.assertEqual(
            Ticket.objects.filter(
                user=self.attendee, event=self.paid_event
            ).count(),
            1,
        )

    # 13. Paid registration cancellation rejected
    @patch("events.views.get_razorpay_client")
    def test_cancel_paid_registration_rejected(self, mock_get_client):
        self._create_pending_payment(order_id="order_no_cancel")
        mock_get_client.return_value = self._mock_razorpay_client(
            order_id="order_no_cancel",
            payment_id="pay_no_cancel",
            amount=49900,
        )

        self.client.force_authenticate(user=self.attendee)
        verify_res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_no_cancel",
                "razorpay_payment_id": "pay_no_cancel",
                "razorpay_signature": "sig_no_cancel",
            },
            format="json",
        )
        self.assertEqual(verify_res.status_code, status.HTTP_200_OK)
        registration_id = verify_res.data["registration"]["id"]

        cancel_res = self.client.delete(
            f"/events/registrations/{registration_id}/"
        )
        self.assertEqual(cancel_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("paid", str(cancel_res.data).lower())
        self.assertTrue(Registration.objects.filter(pk=registration_id).exists())
        self.assertTrue(
            Ticket.objects.filter(
                registration_id=registration_id, status=Ticket.Status.VALID
            ).exists()
        )
