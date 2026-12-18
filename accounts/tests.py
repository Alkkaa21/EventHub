from django.contrib.auth.models import User
from rest_framework import status
from rest_framework.test import APITestCase


class AccountsAuthAPITests(APITestCase):
    REGISTER_URL = "/accounts/register/"
    LOGIN_URL = "/accounts/login/"
    PROFILE_URL = "/accounts/profile/"

    def setUp(self):
        self.existing_user = User.objects.create_user(
            username="existinguser",
            email="existing@example.com",
            password="ExistingStrongPassword123!",
            first_name="Existing",
            last_name="User",
        )

    def _valid_registration_payload(self, **overrides):
        payload = {
            "full_name": "Ada Lovelace",
            "username": "adalovelace",
            "email": "Ada@Example.com",
            "password": "EventHubSecure99!",
            "confirm_password": "EventHubSecure99!",
        }
        payload.update(overrides)
        return payload

    def test_register_success(self):
        response = self.client.post(
            self.REGISTER_URL,
            self._valid_registration_payload(),
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data, {"message": "User created successfully"})

        user = User.objects.get(username="adalovelace")
        self.assertEqual(user.email, "ada@example.com")
        self.assertEqual(user.first_name, "Ada")
        self.assertEqual(user.last_name, "Lovelace")
        self.assertNotEqual(user.password, "EventHubSecure99!")
        self.assertTrue(user.check_password("EventHubSecure99!"))

    def test_register_duplicate_username_rejected(self):
        for candidate_username in ["existinguser", "ExistingUser"]:
            response = self.client.post(
                self.REGISTER_URL,
                self._valid_registration_payload(
                    username=candidate_username,
                    email="unique_person@example.com",
                ),
                format="json",
            )
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertIn("username", response.data)

    def test_register_duplicate_email_rejected(self):
        for candidate_email in ["existing@example.com", "EXISTING@EXAMPLE.COM"]:
            response = self.client.post(
                self.REGISTER_URL,
                self._valid_registration_payload(
                    username="brandnewuser",
                    email=candidate_email,
                ),
                format="json",
            )
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertIn("email", response.data)

    def test_register_invalid_email_rejected(self):
        response = self.client.post(
            self.REGISTER_URL,
            self._valid_registration_payload(email="not-an-email"),
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("email", response.data)

    def test_register_password_mismatch_rejected(self):
        response = self.client.post(
            self.REGISTER_URL,
            self._valid_registration_payload(
                confirm_password="DifferentPassword123!"
            ),
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("confirm_password", response.data)
        self.assertFalse(User.objects.filter(username="adalovelace").exists())

    def test_register_weak_password_rejected(self):
        for weak_password in ["123456", "password", "adalovelace1"]:
            response = self.client.post(
                self.REGISTER_URL,
                self._valid_registration_payload(
                    password=weak_password,
                    confirm_password=weak_password,
                ),
                format="json",
            )
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertIn("password", response.data)
        self.assertFalse(User.objects.filter(username="adalovelace").exists())

    def test_register_missing_required_fields_rejected(self):
        required_fields = [
            "full_name",
            "username",
            "email",
            "password",
            "confirm_password",
        ]
        for field in required_fields:
            payload = self._valid_registration_payload()
            payload.pop(field)
            response = self.client.post(
                self.REGISTER_URL,
                payload,
                format="json",
            )
            self.assertEqual(
                response.status_code,
                status.HTTP_400_BAD_REQUEST,
                f"Expected 400 when missing {field}",
            )
            self.assertIn(field, response.data)

    def test_login_with_username_success(self):
        response = self.client.post(
            self.LOGIN_URL,
            {
                "username": "existinguser",
                "password": "ExistingStrongPassword123!",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("access", response.data)
        self.assertIn("refresh", response.data)
        self.assertNotIn("password", response.data)

        self.client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {response.data['access']}"
        )
        profile_res = self.client.get(self.PROFILE_URL)
        self.assertEqual(profile_res.status_code, status.HTTP_200_OK)
        self.assertEqual(profile_res.data["username"], "existinguser")

    def test_login_with_email_success(self):
        response = self.client.post(
            self.LOGIN_URL,
            {
                "username": "EXISTING@example.com",
                "password": "ExistingStrongPassword123!",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("access", response.data)
        self.assertIn("refresh", response.data)

    def test_login_incorrect_password_returns_401(self):
        for identifier in ["existinguser", "existing@example.com"]:
            response = self.client.post(
                self.LOGIN_URL,
                {
                    "username": identifier,
                    "password": "WrongPassword123!",
                },
                format="json",
            )
            self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
            self.assertEqual(response.data, {"error": "Invalid credentials"})

    def test_login_missing_required_fields_returns_400(self):
        for payload in [
            {},
            {"username": "existinguser"},
            {"password": "ExistingStrongPassword123!"},
            {"username": "   ", "password": "ExistingStrongPassword123!"},
        ]:
            response = self.client.post(
                self.LOGIN_URL,
                payload,
                format="json",
            )
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
