from datetime import date, time, timedelta
import threading
from unittest import skipIf

from django.conf import settings
from django.contrib.auth.models import User
from django.db import connection
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase, APITransactionTestCase
from rest_framework_simplejwt.tokens import RefreshToken

from events.models import Event, Registration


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








from decimal import Decimal
from unittest.mock import MagicMock, patch

from django.test import override_settings

from events.models import Payment
from events.payments import RazorpaySignatureError, rupees_to_paise


def _make_mock_razorpay_client(order_id="order_test_001", payment_payload=None):
    client = MagicMock()
    client.order.create.return_value = {"id": order_id, "status": "created"}
    client.utility.verify_payment_signature.return_value = True
    if payment_payload is not None:
        client.payment.fetch.return_value = payment_payload
    return client


@override_settings(
    RAZORPAY_KEY_ID="rzp_test_dummy_key",
    RAZORPAY_KEY_SECRET="rzp_test_dummy_secret",
    SEAT_HOLD_MINUTES=10,
)
class PaymentFlowAPITests(APITestCase):
    CREATE_ORDER_URL = "/events/payments/create-order/"
    VERIFY_URL = "/events/payments/verify/"

    def setUp(self):
        self.creator = User.objects.create_user(
            username="pay_creator", password="password123"
        )
        self.user1 = User.objects.create_user(
            username="pay_user1", password="password123"
        )
        self.user2 = User.objects.create_user(
            username="pay_user2", password="password123"
        )

        tomorrow = timezone.now().date() + timedelta(days=2)
        yesterday = timezone.now().date() - timedelta(days=1)

        self.paid_event = Event.objects.create(
            creator=self.creator,
            title="Paid Workshop",
            description="Hands-on Django & Postgres",
            date=tomorrow,
            time=time(14, 0),
            venue="Main Auditorium",
            capacity=1,
            price=Decimal("199.99"),
        )
        self.free_event = Event.objects.create(
            creator=self.creator,
            title="Free Meetup",
            description="Open community session",
            date=tomorrow,
            time=time(16, 0),
            venue="Lobby Hall",
            capacity=5,
            price=Decimal("0.00"),
        )
        self.past_paid_event = Event.objects.create(
            creator=self.creator,
            title="Past Paid Event",
            description="Already finished",
            date=yesterday,
            time=time(10, 0),
            venue="Old Room",
            capacity=5,
            price=Decimal("250.00"),
        )

    def _captured_payload(self, order_id, amount_paise, payment_id="pay_test_001", currency="INR"):
        return {
            "id": payment_id,
            "order_id": order_id,
            "amount": amount_paise,
            "currency": currency,
            "status": "captured",
        }

    def test_rupees_to_paise_uses_decimal_precision(self):
        self.assertEqual(rupees_to_paise(Decimal("19.99")), 1999)
        self.assertEqual(rupees_to_paise(Decimal("100.10")), 10010)
        self.assertEqual(rupees_to_paise(Decimal("199.99")), 19999)
        with self.assertRaises(ValueError):
            rupees_to_paise(Decimal("0.00"))

    def test_free_registration_endpoint_rejects_paid_event(self):
        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            "/events/register/",
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Razorpay", str(response.data))
        self.assertFalse(
            Registration.objects.filter(user=self.user1, event=self.paid_event).exists()
        )

    @patch("events.views.get_razorpay_client")
    def test_create_order_success_ignores_client_amount_and_uses_paise(self, mock_get_client):
        mock_client = _make_mock_razorpay_client(order_id="order_abc_123")
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id, "amount": 1},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["order_id"], "order_abc_123")
        self.assertEqual(response.data["amount"], 19999)
        self.assertEqual(response.data["amount_rupees"], "199.99")
        self.assertEqual(response.data["currency"], "INR")
        self.assertEqual(response.data["key_id"], "rzp_test_dummy_key")
        self.assertFalse(response.data["reused"])
        self.assertNotIn("rzp_test_dummy_secret", str(response.data))

        call_kwargs = mock_client.order.create.call_args.kwargs["data"]
        self.assertEqual(call_kwargs["amount"], 19999)
        self.assertIsInstance(call_kwargs["amount"], int)
        self.assertEqual(call_kwargs["currency"], "INR")
        self.assertEqual(call_kwargs["payment_capture"], 1)

        payment = Payment.objects.get(razorpay_order_id="order_abc_123")
        self.assertEqual(payment.status, Payment.Status.PENDING)
        self.assertEqual(payment.amount, Decimal("199.99"))
        self.assertEqual(payment.amount_paise, 19999)
        self.assertEqual(payment.event_title_snapshot, self.paid_event.title)
        remaining = (payment.expires_at - timezone.now()).total_seconds()
        self.assertGreater(remaining, 540)
        self.assertLessEqual(remaining, 605)

    @patch("events.views.get_razorpay_client")
    def test_create_order_invalid_event_returns_400(self, mock_get_client):
        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": 99999},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        mock_get_client.assert_not_called()

    @patch("events.views.get_razorpay_client")
    def test_create_order_past_event_returns_400(self, mock_get_client):
        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.past_paid_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        mock_get_client.assert_not_called()

    @patch("events.views.get_razorpay_client")
    def test_create_order_free_event_returns_400(self, mock_get_client):
        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.free_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        mock_get_client.assert_not_called()

    @patch("events.views.get_razorpay_client")
    def test_create_order_already_registered_returns_400(self, mock_get_client):
        Registration.objects.create(user=self.user1, event=self.paid_event)
        self.client.force_authenticate(user=self.user1)
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        mock_get_client.assert_not_called()

    def test_create_order_unauthorized_returns_401(self):
        response = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    @patch("events.views.get_razorpay_client")
    def test_create_order_full_event_with_active_hold_returns_400(self, mock_get_client):
        mock_client = _make_mock_razorpay_client(order_id="order_hold_1")
        mock_get_client.return_value = mock_client

        # user1 takes the only seat via active hold
        self.client.force_authenticate(user=self.user1)
        r1 = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(r1.status_code, status.HTTP_201_CREATED)

        # Event list reflects active hold and 0 spots left
        list_res = self.client.get("/events/")
        target = next(e for e in list_res.data["results"] if e["id"] == self.paid_event.id)
        self.assertEqual(target["active_hold_count"], 1)
        self.assertEqual(target["spots_left"], 0)

        # user2 cannot create an order for the held last seat
        self.client.force_authenticate(user=self.user2)
        r2 = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(r2.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("full", str(r2.data))
        self.assertEqual(mock_client.order.create.call_count, 1)

    @patch("events.views.get_razorpay_client")
    def test_create_order_retry_reuses_active_hold_without_extra_seat(self, mock_get_client):
        mock_client = _make_mock_razorpay_client(order_id="order_retry_1")
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.user1)
        r1 = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        r2 = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(r1.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r2.status_code, status.HTTP_200_OK)
        self.assertTrue(r2.data["reused"])
        self.assertEqual(r2.data["order_id"], "order_retry_1")
        self.assertEqual(mock_client.order.create.call_count, 1)
        self.assertEqual(Payment.objects.filter(event=self.paid_event).count(), 1)

    @patch("events.views.get_razorpay_client")
    def test_expired_hold_released_and_seat_reclaimed(self, mock_get_client):
        expired_payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_expired_1",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() - timedelta(minutes=1),
        )

        # Event list excludes expired hold from active_hold_count / spots_left
        list_res = self.client.get("/events/")
        target = next(e for e in list_res.data["results"] if e["id"] == self.paid_event.id)
        self.assertEqual(target["active_hold_count"], 0)
        self.assertEqual(target["spots_left"], 1)

        mock_get_client.return_value = _make_mock_razorpay_client(order_id="order_user2_1")
        self.client.force_authenticate(user=self.user2)
        res = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        expired_payment.refresh_from_db()
        self.assertEqual(expired_payment.status, Payment.Status.EXPIRED)

    @patch("events.views.get_razorpay_client")
    def test_create_order_network_error_returns_502_and_no_hold_created(self, mock_get_client):
        mock_client = MagicMock()
        mock_client.order.create.side_effect = ConnectionError("Razorpay unreachable")
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.CREATE_ORDER_URL,
            {"event": self.paid_event.id},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_502_BAD_GATEWAY)
        self.assertEqual(Payment.objects.filter(event=self.paid_event).count(), 0)

    @patch("events.views.get_razorpay_client")
    def test_verify_payment_success_creates_registration(self, mock_get_client):
        payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_ok_1",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        mock_get_client.return_value = _make_mock_razorpay_client(
            payment_payload=self._captured_payload("order_ok_1", 19999, "pay_ok_1")
        )

        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_ok_1",
                "razorpay_payment_id": "pay_ok_1",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["status"], Payment.Status.COMPLETED)
        self.assertFalse(res.data["already_verified"])
        self.assertTrue(res.data["registration"]["is_paid"])

        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.COMPLETED)
        self.assertEqual(payment.razorpay_payment_id, "pay_ok_1")
        self.assertIsNotNone(payment.registration_id)
        self.assertIsNotNone(payment.verified_at)

        # Appears as is_paid=True in /events/my-registrations/
        my_regs = self.client.get("/events/my-registrations/")
        self.assertEqual(my_regs.status_code, status.HTTP_200_OK)
        self.assertTrue(my_regs.data[0]["is_paid"])

    def test_verify_payment_unauthorized_returns_401(self):
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_x",
                "razorpay_payment_id": "pay_x",
                "razorpay_signature": "sig_x",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)

    @patch("events.views.get_razorpay_client")
    def test_verify_payment_wrong_user_returns_404(self, mock_get_client):
        Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_u1_only",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        self.client.force_authenticate(user=self.user2)
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_u1_only",
                "razorpay_payment_id": "pay_u1",
                "razorpay_signature": "sig_u1",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)
        mock_get_client.assert_not_called()

    @patch("events.views.get_razorpay_client")
    def test_verify_payment_invalid_signature_returns_400(self, mock_get_client):
        payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_badsig",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        mock_client = MagicMock()
        mock_client.utility.verify_payment_signature.side_effect = RazorpaySignatureError(
            "Invalid payment signature."
        )
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_badsig",
                "razorpay_payment_id": "pay_badsig",
                "razorpay_signature": "sig_bad",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.PENDING)
        self.assertEqual(Registration.objects.count(), 0)

    @patch("events.views.get_razorpay_client")
    def test_verify_payment_amount_mismatch_returns_400(self, mock_get_client):
        payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_amt_mismatch",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        mock_get_client.return_value = _make_mock_razorpay_client(
            payment_payload=self._captured_payload("order_amt_mismatch", 100, "pay_amt_bad")
        )

        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_amt_mismatch",
                "razorpay_payment_id": "pay_amt_bad",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("amount", str(res.data).lower())
        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.PENDING)
        self.assertEqual(Registration.objects.count(), 0)

    @patch("events.views.get_razorpay_client")
    def test_verify_payment_order_id_mismatch_returns_400(self, mock_get_client):
        Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_expected",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        mock_get_client.return_value = _make_mock_razorpay_client(
            payment_payload=self._captured_payload("order_other", 19999, "pay_mismatch")
        )

        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_expected",
                "razorpay_payment_id": "pay_mismatch",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Registration.objects.count(), 0)

    @patch("events.views.get_razorpay_client")
    def test_verify_payment_authorized_keeps_hold_and_allows_retry(self, mock_get_client):
        payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_auth_1",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        mock_client = _make_mock_razorpay_client(
            payment_payload={
                "id": "pay_auth_1",
                "order_id": "order_auth_1",
                "amount": 19999,
                "currency": "INR",
                "status": "authorized",
            }
        )
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.user1)
        r1 = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_auth_1",
                "razorpay_payment_id": "pay_auth_1",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(r1.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(r1.data["status"], "authorized")
        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.PENDING)
        self.assertEqual(Registration.objects.count(), 0)

        # Retry after Razorpay captures the payment
        mock_client.payment.fetch.return_value = self._captured_payload(
            "order_auth_1", 19999, "pay_auth_1"
        )
        r2 = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_auth_1",
                "razorpay_payment_id": "pay_auth_1",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(r2.status_code, status.HTTP_200_OK)
        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.COMPLETED)
        self.assertEqual(Registration.objects.count(), 1)

    @patch("events.views.get_razorpay_client")
    def test_verify_payment_network_error_keeps_hold_and_allows_retry(self, mock_get_client):
        payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_neterr_1",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        mock_client = _make_mock_razorpay_client()
        mock_client.payment.fetch.side_effect = TimeoutError("Gateway timeout")
        mock_get_client.return_value = mock_client

        self.client.force_authenticate(user=self.user1)
        r1 = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_neterr_1",
                "razorpay_payment_id": "pay_neterr_1",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(r1.status_code, status.HTTP_502_BAD_GATEWAY)
        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.PENDING)
        self.assertEqual(Registration.objects.count(), 0)

        # Retry once Razorpay responds
        mock_client.payment.fetch.side_effect = None
        mock_client.payment.fetch.return_value = self._captured_payload(
            "order_neterr_1", 19999, "pay_neterr_1"
        )
        r2 = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_neterr_1",
                "razorpay_payment_id": "pay_neterr_1",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(r2.status_code, status.HTTP_200_OK)
        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.COMPLETED)
        self.assertEqual(Registration.objects.count(), 1)

    @patch("events.views.get_razorpay_client")
    def test_verify_payment_is_idempotent_no_duplicate_registration(self, mock_get_client):
        Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_idem_1",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        mock_get_client.return_value = _make_mock_razorpay_client(
            payment_payload=self._captured_payload("order_idem_1", 19999, "pay_idem_1")
        )

        payload = {
            "razorpay_order_id": "order_idem_1",
            "razorpay_payment_id": "pay_idem_1",
            "razorpay_signature": "sig_valid",
        }
        self.client.force_authenticate(user=self.user1)
        r1 = self.client.post(self.VERIFY_URL, payload, format="json")
        r2 = self.client.post(self.VERIFY_URL, payload, format="json")
        self.assertEqual(r1.status_code, status.HTTP_200_OK)
        self.assertEqual(r2.status_code, status.HTTP_200_OK)
        self.assertFalse(r1.data["already_verified"])
        self.assertTrue(r2.data["already_verified"])
        self.assertEqual(
            Registration.objects.filter(user=self.user1, event=self.paid_event).count(),
            1,
        )

    @patch("events.views.get_razorpay_client")
    def test_verify_expired_order_when_seat_free_succeeds(self, mock_get_client):
        payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_exp_free",
            status=Payment.Status.EXPIRED,
            expires_at=timezone.now() - timedelta(minutes=5),
        )
        mock_get_client.return_value = _make_mock_razorpay_client(
            payment_payload=self._captured_payload("order_exp_free", 19999, "pay_exp_free")
        )

        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_exp_free",
                "razorpay_payment_id": "pay_exp_free",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        payment.refresh_from_db()
        self.assertEqual(payment.status, Payment.Status.COMPLETED)
        self.assertEqual(Registration.objects.filter(event=self.paid_event).count(), 1)

    @patch("events.views.get_razorpay_client")
    def test_verify_expired_order_when_full_records_needs_review(self, mock_get_client):
        expired_payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_exp_full",
            status=Payment.Status.EXPIRED,
            expires_at=timezone.now() - timedelta(minutes=5),
        )
        # user2 already took the only seat
        Registration.objects.create(user=self.user2, event=self.paid_event)

        mock_get_client.return_value = _make_mock_razorpay_client(
            payment_payload=self._captured_payload("order_exp_full", 19999, "pay_exp_full")
        )

        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_exp_full",
                "razorpay_payment_id": "pay_exp_full",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(res.data["status"], Payment.Status.NEEDS_REVIEW)

        expired_payment.refresh_from_db()
        self.assertEqual(expired_payment.status, Payment.Status.NEEDS_REVIEW)
        self.assertEqual(expired_payment.razorpay_payment_id, "pay_exp_full")
        self.assertTrue(bool(expired_payment.review_reason))
        # Must NOT over-sell
        self.assertEqual(Registration.objects.filter(event=self.paid_event).count(), 1)

    @patch("events.views.get_razorpay_client")
    def test_verify_expired_order_ignores_same_user_newer_hold_and_closes_it(
        self, mock_get_client
    ):
        # capacity=1: user1's old order expired, then user1 created a newer hold for the seat
        old_order = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_old_exp",
            status=Payment.Status.EXPIRED,
            expires_at=timezone.now() - timedelta(minutes=15),
        )
        newer_hold = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_newer_hold",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=8),
        )
        mock_get_client.return_value = _make_mock_razorpay_client(
            payment_payload=self._captured_payload("order_old_exp", 19999, "pay_old_exp")
        )

        self.client.force_authenticate(user=self.user1)
        res = self.client.post(
            self.VERIFY_URL,
            {
                "razorpay_order_id": "order_old_exp",
                "razorpay_payment_id": "pay_old_exp",
                "razorpay_signature": "sig_valid",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["status"], Payment.Status.COMPLETED)

        old_order.refresh_from_db()
        newer_hold.refresh_from_db()
        self.assertEqual(old_order.status, Payment.Status.COMPLETED)
        self.assertEqual(newer_hold.status, Payment.Status.EXPIRED)
        self.assertIn("order_old_exp", newer_hold.review_reason)
        self.assertEqual(Registration.objects.filter(event=self.paid_event).count(), 1)
        self.assertEqual(
            Payment.objects.filter(
                event=self.paid_event,
                status=Payment.Status.PENDING,
            ).count(),
            0,
        )

    def test_capacity_edit_counts_active_holds(self):
        self.paid_event.capacity = 2
        self.paid_event.save(update_fields=["capacity"])
        Registration.objects.create(user=self.user1, event=self.paid_event)
        hold = Payment.objects.create(
            user=self.user2,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_cap_hold",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )

        self.client.force_authenticate(user=self.creator)
        bad_patch = self.client.patch(
            f"/events/{self.paid_event.id}/",
            {"capacity": 1},
            format="json",
        )
        self.assertEqual(bad_patch.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("capacity", bad_patch.data)

        # Once the hold expires, capacity can be reduced to 1
        hold.expires_at = timezone.now() - timedelta(minutes=1)
        hold.save(update_fields=["expires_at"])
        good_patch = self.client.patch(
            f"/events/{self.paid_event.id}/",
            {"capacity": 1},
            format="json",
        )
        self.assertEqual(good_patch.status_code, status.HTTP_200_OK)
        self.assertEqual(good_patch.data["capacity"], 1)

    def test_delete_event_blocked_with_active_hold(self):
        Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_del_hold",
            status=Payment.Status.PENDING,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        self.client.force_authenticate(user=self.creator)
        res = self.client.delete(f"/events/{self.paid_event.id}/")
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("hold", str(res.data).lower())
        self.assertTrue(Event.objects.filter(pk=self.paid_event.id).exists())

    def test_delete_event_preserves_payment_records(self):
        payment = Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_keep_after_del",
            status=Payment.Status.EXPIRED,
            expires_at=timezone.now() - timedelta(minutes=5),
        )
        self.client.force_authenticate(user=self.creator)
        res = self.client.delete(f"/events/{self.paid_event.id}/")
        self.assertEqual(res.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Event.objects.filter(pk=self.paid_event.id).exists())

        payment.refresh_from_db()
        self.assertIsNone(payment.event_id)
        self.assertEqual(payment.event_title_snapshot, "Paid Workshop")

    def test_cancel_paid_registration_blocked(self):
        reg = Registration.objects.create(user=self.user1, event=self.paid_event)
        Payment.objects.create(
            user=self.user1,
            event=self.paid_event,
            event_title_snapshot=self.paid_event.title,
            registration=reg,
            amount=self.paid_event.price,
            amount_paise=19999,
            currency="INR",
            razorpay_order_id="order_nocancel",
            razorpay_payment_id="pay_nocancel",
            status=Payment.Status.COMPLETED,
            expires_at=timezone.now() + timedelta(minutes=10),
            verified_at=timezone.now(),
        )
        self.client.force_authenticate(user=self.user1)
        res = self.client.delete(f"/events/registrations/{reg.id}/")
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("paid", str(res.data).lower())
        self.assertTrue(Registration.objects.filter(pk=reg.id).exists())

    def test_cancel_free_registration_on_event_later_made_paid_is_allowed(self):
        # User registers while the event is free (no linked Payment record)
        reg = Registration.objects.create(user=self.user1, event=self.free_event)
        # Organizer raises the price later
        self.free_event.price = Decimal("100.00")
        self.free_event.save(update_fields=["price"])

        self.client.force_authenticate(user=self.user1)
        res = self.client.delete(f"/events/registrations/{reg.id}/")
        self.assertEqual(res.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Registration.objects.filter(pk=reg.id).exists())


@skipIf(
    connection.vendor == "sqlite",
    "SQLite ignores select_for_update() row locking, so row-level concurrency guarantees cannot be tested on SQLite.",
)
@override_settings(
    RAZORPAY_KEY_ID="rzp_test_dummy_key",
    RAZORPAY_KEY_SECRET="rzp_test_dummy_secret",
    SEAT_HOLD_MINUTES=10,
)
class PaidOrderConcurrencyTests(APITransactionTestCase):
    CREATE_ORDER_URL = "/events/payments/create-order/"

    def setUp(self):
        self.creator = User.objects.create_user(
            username="pconc_creator", password="password123"
        )
        tomorrow = timezone.now().date() + timedelta(days=2)
        self.event = Event.objects.create(
            creator=self.creator,
            title="Exclusive Paid Workshop",
            description="Only 1 seat",
            date=tomorrow,
            time=time(14, 0),
            venue="Room 202",
            capacity=1,
            price=Decimal("500.00"),
        )
        self.competing_users = [
            User.objects.create_user(
                username=f"pconc_user_{i}", password="password123"
            )
            for i in range(10)
        ]

    @patch("events.views.get_razorpay_client")
    def test_concurrent_create_order_last_seat_only_one_hold(self, mock_get_client):
        order_counter = {"n": 0}
        counter_lock = threading.Lock()

        def fake_create(data):
            with counter_lock:
                order_counter["n"] += 1
                return {"id": f"order_conc_{order_counter['n']}", "status": "created"}

        mock_client = MagicMock()
        mock_client.order.create.side_effect = fake_create
        mock_get_client.return_value = mock_client

        results = []
        results_lock = threading.Lock()
        barrier = threading.Barrier(len(self.competing_users))

        def create_order(user):
            try:
                from rest_framework.test import APIClient

                client = APIClient()
                client.force_authenticate(user=user)
                barrier.wait(timeout=10)
                response = client.post(
                    self.CREATE_ORDER_URL,
                    {"event": self.event.id},
                    format="json",
                )
                with results_lock:
                    results.append((user.username, response.status_code, response.data))
            finally:
                connection.close()

        threads = [
            threading.Thread(target=create_order, args=(u,))
            for u in self.competing_users
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        statuses = [r[1] for r in results]
        self.assertEqual(statuses.count(status.HTTP_201_CREATED), 1, statuses)
        self.assertEqual(statuses.count(status.HTTP_400_BAD_REQUEST), 9, statuses)
        self.assertEqual(
            Payment.objects.filter(
                event=self.event,
                status=Payment.Status.PENDING,
            ).count(),
            1,
        )

    @patch("events.views.get_razorpay_client")
    def test_concurrent_create_order_same_user_creates_only_one_hold(self, mock_get_client):
        self.event.capacity = 5
        self.event.save(update_fields=["capacity"])

        order_counter = {"n": 0}
        counter_lock = threading.Lock()

        def fake_create(data):
            with counter_lock:
                order_counter["n"] += 1
                return {"id": f"order_same_{order_counter['n']}", "status": "created"}

        mock_client = MagicMock()
        mock_client.order.create.side_effect = fake_create
        mock_get_client.return_value = mock_client

        user = self.competing_users[0]
        results = []
        results_lock = threading.Lock()
        barrier = threading.Barrier(5)

        def create_order():
            try:
                from rest_framework.test import APIClient

                client = APIClient()
                client.force_authenticate(user=user)
                barrier.wait(timeout=10)
                response = client.post(
                    self.CREATE_ORDER_URL,
                    {"event": self.event.id},
                    format="json",
                )
                with results_lock:
                    results.append(response.status_code)
            finally:
                connection.close()

        threads = [threading.Thread(target=create_order) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(results.count(status.HTTP_201_CREATED), 1, results)
        self.assertEqual(results.count(status.HTTP_200_OK), 4, results)
        self.assertEqual(
            Payment.objects.filter(user=user, event=self.event).count(),
            1,
        )
