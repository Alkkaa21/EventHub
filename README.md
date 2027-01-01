# EventHub

EventHub is a full-stack event management platform built with **Django REST Framework**, **PostgreSQL**, and **React**. It supports the complete event lifecycle: user authentication with JWTs, event discovery with search/filtering/sorting/pagination, event creation and management, concurrency-safe registration and temporary seat holds, online payments via Razorpay, QR-based digital ticket generation and camera/manual check-in, registration confirmation emails via Resend, and an organizer dashboard.

---

## Live Demo & Repository

- **Live Frontend:** [https://event-hub-nu-five.vercel.app](https://event-hub-nu-five.vercel.app)
- **GitHub Repository:** [https://github.com/Alkkaa21/EventHub](https://github.com/Alkkaa21/EventHub)

> **Note:** The backend is hosted on Render's free plan, so it spins down after periods of inactivity. The first request after inactivity may take about a minute to wake up.

---

## Features

- **User Registration & JWT Authentication**: Register with full name, username, email, and password (validated with Django password validators and confirmation matching). Sign in using username or email with an optional "Remember me" toggle (`localStorage` when checked, `sessionStorage` when unchecked). `apiFetch` handles transparent access-token refresh with in-flight request deduplication, and `ProtectedRoute` guards authenticated routes.
- **Event Discovery, Search, Filtering, Sorting & Pagination**: Paginated event catalog (`PAGE_SIZE = 6`) with deterministic ordering (`date`, `time`, `id`), Previous/Next navigation, debounced (300 ms) search across title and description, date range filtering (`date_from`, `date_to`), `free` and `upcoming` filters, ascending/descending date ordering, and URL query parameter synchronization.
- **Event Creation, Editing & Deletion**: Create events with optional cover image URLs and live card preview. Edit upcoming events (enforcing `capacity >= registered_count + active_hold_count`), and delete events that have not started and have no active registrations or seat holds.
- **Concurrency-Safe Registration & Seat Management**: Pessimistic row-level locking (`select_for_update()`) inside `transaction.atomic()` prevents overselling the last available seat under simultaneous requests, counting both confirmed registrations and active payment seat holds, backed by database `UniqueConstraint`s.
- **Online Payment Integration (Razorpay)**: Paid events use Razorpay Checkout with server-side order creation, temporary seat holds (`SEAT_HOLD_MINUTES = 10` by default), HMAC signature verification, live payment status verification via the Razorpay API, idempotent retry handling, and `needs_review` recording for edge cases.
- **QR-Based Digital Ticket Generation**: Every confirmed free or paid registration atomically generates a `Ticket` with a cryptographically random URL-safe token (`secrets.token_urlsafe(32)`) and an SVG QR code data URI generated with `segno`.
- **QR Ticket Scanning & Check-In**: Organizers can scan attendee QR codes using the browser camera (`html5-qrcode`) or enter ticket tokens manually at `/check-in` (or `/check-in/:eventId`), with atomic row-level locking preventing duplicate check-ins.
- **Registration Confirmation Emails**: Sends transactional confirmation emails via the Resend HTTPS API upon free registration and after commit of verified paid registrations, with atomic deduplication via `confirmation_email_sent_at`.
- **My Registrations & My Tickets**: View bookings organized into **Upcoming**, **Past**, and **Cancelled** tabs, inspect digital QR passes, and cancel free registrations before an event starts (marking the ticket cancelled and releasing the seat).
- **Organizer Dashboard**: Dedicated `/dashboard` view displaying total events created, total registrations, and a per-event breakdown of registrations, capacity, and remaining spots.
- **Responsive UI & Error Handling**: Standardized `ApiError` parsing (`errors.js`), toast notifications, inline feedback alerts with retry/dismiss actions, and responsive navigation with a mobile menu and organizer-aware dropdown.

---

## Payment Integration

Paid events (`price > 0`) are processed in **INR** using **Razorpay** (`razorpay` Python SDK on the backend and Razorpay Checkout `checkout.js` on the frontend). Direct registration via `POST /events/register/` is rejected for paid events.

### Payment Workflow

1. **Order Initiation & Seat Hold (`POST /events/payments/create-order/`)**:
   - Acquires a `select_for_update()` lock on the `Event` row inside `transaction.atomic()`.
   - Rejects events that have already started, free events, and users who are already registered.
   - Expires any overdue `PENDING` holds for the event (`expires_at <= now` → `expired`).
   - Reuses an existing unexpired `PENDING` hold for the same `(user, event)` (`200 OK`, `reused: true`) instead of creating duplicate orders.
   - Verifies available capacity (`Registration.count() + active_hold_count < capacity`).
   - Converts `event.price` to integer paise (`rupees_to_paise()`), creates a Razorpay order with `payment_capture: 1`, and stores a `Payment` record in `pending` status with `expires_at = now + timedelta(minutes=SEAT_HOLD_MINUTES)` (default `10` minutes).
   - Returns `order_id`, `amount` (paise), `amount_rupees`, `currency`, `key_id`, `expires_at`, `event_id`, `event_title`, and `reused`. `RAZORPAY_KEY_SECRET` never leaves the backend.

2. **Checkout Modal (`Eventhub-Frontend/src/razorpay.js` & `Events.jsx`)**:
   - Dynamically loads `https://checkout.razorpay.com/v1/checkout.js` and opens Razorpay Checkout.
   - If the user closes the modal (`modal.ondismiss`), the UI notifies them that their temporary seat hold remains active briefly for retry.
   - If Razorpay emits `payment.failed`, the error description is surfaced in a toast notification.

3. **Backend Verification (`POST /events/payments/verify/`)**:
   - Looks up the `Payment` scoped strictly to `request.user` (`404` if not found).
   - Verifies the HMAC signature via `client.utility.verify_payment_signature(...)` (`400` on mismatch).
   - Fetches the payment directly from Razorpay (`client.payment.fetch(razorpay_payment_id)`) and verifies that `order_id`, `currency`, and `amount` match the stored `Payment`.
   - Checks Razorpay payment status:
     - `"authorized"` (not yet captured): returns `409 Conflict` and keeps the seat hold intact so verification can be retried.
     - Any status other than `"captured"`: returns `400 Bad Request`.
     - Transient gateway/network errors return `502 Bad Gateway` while leaving the seat hold intact for retry.
   - Inside `transaction.atomic()` (locking `Event` first, then `Payment`):
     - **Idempotency**: If the payment is already `completed` with the same `razorpay_payment_id`, returns `200 OK` with `already_verified: true`. If completed with a different `razorpay_payment_id`, returns `400 Bad Request`.
     - **Duplicate Payment ID**: Rejects if `razorpay_payment_id` is already linked to a different `Payment` (`400 Bad Request`).
     - **Edge-Case Review (`needs_review`, `409 Conflict`)**: If the event was deleted, the user is already registered, or the seat hold expired and no seats remain, the captured payment is saved with status `needs_review` and a `review_reason` so captured payments are never silently dropped.
     - **Completion**: Creates `Registration` and `Ticket` atomically, schedules `send_registration_confirmation_email` via `transaction.on_commit(...)`, marks any other `pending` holds by that user for that event as `expired`, and updates the `Payment` to `completed` with `verified_at`.

### Stored Payment Statuses (`Payment.Status`)

| Status | Meaning |
| --- | --- |
| `pending` | Razorpay order created; temporary seat hold active until `expires_at` |
| `completed` | Signature and Razorpay capture verified; `Registration` and `Ticket` created |
| `failed` | Defined in model choices for failed payment states |
| `expired` | Seat hold passed `expires_at` or was superseded by another completed order |
| `needs_review` | Payment captured by Razorpay, but registration could not complete automatically (e.g., expired hold on a full event, deleted event, or duplicate registration) |

---

## QR Ticket System

### Ticket Generation & Association

- **When generated**: A `Ticket` is created atomically inside `transaction.atomic()` alongside `Registration` — either in `RegistrationSerializer.create()` (for free events) or in `VerifyPaymentView.post()` (for paid events).
- **Associations**: Each `Ticket` has a `OneToOneField` to `Registration` (`on_delete=SET_NULL`, `related_name="ticket"`), plus `ForeignKey` references to `User` and `Event`. A partial `UniqueConstraint` (`unique_valid_ticket_per_user_event`) enforces at most one `valid` ticket per `(user, event)`.
- **Opaque Token & QR Code**: `generate_ticket_token()` generates a 32-byte URL-safe token (`secrets.token_urlsafe(32)`). `TicketSerializer` uses `segno` (`error="m"`, `scale=6`, `border=4`) to render an SVG data URI (`qr_code`) encoding **only** the opaque `token`. Cancelled tickets return `qr_code: null`.

### Scanning, Validation & Check-In

- **Frontend Scanner (`/check-in` and `/check-in/:eventId`)**: `Scanner.jsx` uses `html5-qrcode` (`Html5Qrcode`, rear camera `facingMode: "environment"`, `fps: 10`) for live QR scanning (with a 2.5-second duplicate-frame debounce and HTTPS/localhost check), alongside a manual token entry input and an optional event selector to restrict check-ins to a specific event.
- **Backend Validation (`POST /events/tickets/check-in/`)**:
  - Acquires a row-level lock on `Ticket` (`select_for_update(of=("self",))`) inside `transaction.atomic()`.
  - Enforces `IsEventCreator` against `ticket.event` (`403 Forbidden` if another user attempts to check in a ticket).
  - Handles invalid and duplicate attempts:
    - Unknown token → `404 Not Found` (`status: "invalid_ticket"`)
    - Selected `event` does not match `ticket.event_id` → `400 Bad Request` (`status: "wrong_event"`)
    - Cancelled ticket (`status != "valid"`) → `400 Bad Request` (`status: "invalid_ticket"`)
    - Already checked in (`checked_in_at` is set) → `409 Conflict` (`status: "already_checked_in"`, returning original `checked_in_at` and ticket summary)
    - Valid & unchecked → records `checked_in_at = timezone.now()` and `checked_in_by = request.user`, returning `200 OK` (`status: "checked_in"`).
- **Cancellation**: Cancelling a free registration (`DELETE /events/registrations/<id>/`) sets the ticket's `status` to `cancelled`, records `cancelled_at`, and clears `registration=None` before deleting the `Registration`. Paid registrations cannot be cancelled via the API (refunds are not supported).

---

## Email Notifications

Registration confirmation emails are implemented in `events/email.py` using the **Resend** HTTPS API (`https://api.resend.com/emails`) via Python's `urllib.request`.

- **Trigger Events**:
  - Free event registration (`RegisterForEventView.post()`).
  - Paid event registration (`VerifyPaymentView.post()` via `transaction.on_commit()`).
- **Email Contents**:
  - **Subject**: `Registration Confirmed: <event.title>`
  - **Body**: Plain-text confirmation addressed to the attendee (`user.get_full_name()` or `username`), including event title, formatted date, time, venue, and a reminder to view their ticket and QR code in the **My Tickets** section.
- **Deduplication & Fault Tolerance**:
  - Uses an atomic conditional update on `Registration.confirmation_email_sent_at` to ensure at most one confirmation email is sent per registration.
  - Skips gracefully if the user has no email address or `RESEND_API_KEY` is not configured.
  - HTTP/network errors are logged without rolling back the registration, and the claim timestamp is cleared so delivery can be retried.

---

## Organizer Dashboard

Organizers have access to a dedicated overview at `/dashboard` (`Dashboard.jsx`) backed by `GET /events/organizer/dashboard/`:

- **Summary Statistics**: Total events created (`total_events`) and total registrations across all organized events (`total_registrations`).
- **Per-Event Breakdown**: Table showing each organized event's title, date & time, venue, `registered_count / capacity`, and `spots_left`, computed in a single annotated ORM query isolated to `creator=request.user`.
- **Event Management**: From `/my-events` (`MyEvents.jsx`), organizers can navigate to `/dashboard`, create events (`/create-event`), edit upcoming events (`/edit-event/:id`), delete eligible events, or launch the QR scanner pre-scoped to an event (`/check-in/:eventId`).

---

## Application Architecture

```text
Eventhub/
├── .github/
│   └── workflows/
│       └── tests.yml                 # CI workflow (PostgreSQL + Django tests, Vite frontend build)
├── backend/                          # Django project configuration (settings.py, urls.py, wsgi.py, asgi.py)
├── accounts/                         # User registration, JWT login, token refresh, profile
├── events/                           # Core domain: events, registrations, payments, tickets, check-in, email, dashboard
│   ├── migrations/
│   ├── email.py                      # Resend HTTPS email delivery with atomic deduplication
│   ├── models.py                     # Event, Registration, Ticket, Payment models
│   ├── payments.py                   # Razorpay client, paise conversion, signature verification, seat holds
│   ├── permissions.py                # IsEventCreator object-level permission
│   ├── serializers.py                # Event, Registration, Ticket (+ segno QR), Check-in, Payment serializers
│   ├── tests.py                      # API, concurrency, ticket, check-in, email, and dashboard tests
│   ├── urls.py                       # /events/ route definitions
│   └── views.py                      # APIViews for events, registrations, payments, tickets, check-in, dashboard
├── Eventhub-Frontend/                # React + Vite single-page application
│   └── src/
│       ├── api.js                    # Centralized API_BASE and apiFetch wrapper with JWT refresh
│       ├── errors.js                 # Standardized ApiError parsing and session-notice helpers
│       ├── razorpay.js               # Dynamic Razorpay Checkout script loader
│       ├── components/               # Navbar, ProtectedRoute
│       └── pages/                    # Landing, Login, Register, Events, MyTickets, MyRegistrations,
│                                     # MyEvents, Dashboard, CreateEvent, Scanner
├── manage.py
└── requirements.txt
```

### Request & Data Flow
1. The React SPA routes authenticated API requests through `apiFetch` in `Eventhub-Frontend/src/api.js`, attaching `Authorization: Bearer <access>`.
2. On `401 Unauthorized`, `apiFetch` calls `/accounts/token/refresh/` once (sharing one `refreshPromise` across concurrent requests) and retries the original request.
3. DRF views validate input via serializers, enforce permissions (`IsAuthenticated`, `IsEventCreator`), run annotated or row-locked ORM queries inside `transaction.atomic()`, and return JSON responses parsed uniformly by `errors.js`.

---

## Database Models and Relationships

Defined in `events/models.py` using Django's built-in `django.contrib.auth.models.User`:

### `Event`
| Field | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BigAutoField` (PK) | Secondary tie-breaker for deterministic ordering |
| `creator` | `ForeignKey(User, on_delete=CASCADE, related_name="events")` | Event organizer |
| `title` | `CharField(max_length=200)` | Event title |
| `description` | `TextField` | Event description |
| `date` | `DateField(db_index=True)` | Indexed for filtering and sorting |
| `time` | `TimeField` | Event start time |
| `venue` | `CharField(max_length=255)` | Event location |
| `capacity` | `IntegerField(validators=[MinValueValidator(1)])` | Minimum capacity is 1 |
| `price` | `DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])` | `0.00` for free events; INR amount for paid events |
| `image_url` | `URLField(max_length=500, blank=True, default="")` | Optional cover image URL |
| `created_at` | `DateTimeField(auto_now_add=True)` | Creation timestamp |

- `Meta.ordering = ["date", "time", "id"]`

### `Registration`
| Field | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BigAutoField` (PK) | Primary key |
| `user` | `ForeignKey(User, on_delete=CASCADE)` | Attendee |
| `event` | `ForeignKey(Event, on_delete=CASCADE)` | Registered event |
| `registered_at` | `DateTimeField(auto_now_add=True)` | Registration timestamp |
| `confirmation_email_sent_at` | `DateTimeField(null=True, blank=True)` | Atomic claim timestamp for email deduplication |

- **Constraint**: `UniqueConstraint(fields=["user", "event"], name="unique_user_event_registration")`

### `Ticket`
| Field | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BigAutoField` (PK) | Primary key |
| `registration` | `OneToOneField(Registration, on_delete=SET_NULL, null=True, blank=True, related_name="ticket")` | Cleared when a free registration is cancelled |
| `user` | `ForeignKey(User, on_delete=CASCADE, related_name="tickets")` | Ticket holder |
| `event` | `ForeignKey(Event, on_delete=CASCADE, related_name="tickets")` | Associated event |
| `token` | `CharField(max_length=64, unique=True, default=generate_ticket_token, editable=False)` | Cryptographically random token encoded in QR |
| `status` | `CharField(max_length=20, choices=["valid", "cancelled"], default="valid", db_index=True)` | Ticket validity status |
| `created_at` | `DateTimeField(auto_now_add=True)` | Creation timestamp |
| `cancelled_at` | `DateTimeField(null=True, blank=True)` | Cancellation timestamp |
| `checked_in_at` | `DateTimeField(null=True, blank=True)` | Check-in timestamp |
| `checked_in_by` | `ForeignKey(User, on_delete=SET_NULL, null=True, blank=True, related_name="checked_in_tickets")` | Organizer who checked in the ticket |

- **Constraint**: `UniqueConstraint(fields=["user", "event"], condition=Q(status="valid"), name="unique_valid_ticket_per_user_event")`
- `Meta.ordering = ["event__date", "event__time", "id"]`

### `Payment`
| Field | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BigAutoField` (PK) | Primary key |
| `user` | `ForeignKey(User, on_delete=PROTECT, related_name="payments")` | Payer |
| `event` | `ForeignKey(Event, on_delete=SET_NULL, null=True, blank=True, related_name="payments")` | Target event |
| `event_title_snapshot` | `CharField(max_length=200, blank=True)` | Preserved title if event is deleted |
| `registration` | `OneToOneField(Registration, on_delete=SET_NULL, null=True, blank=True, related_name="payment")` | Linked registration upon completion |
| `amount` | `DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0.01)])` | Amount in INR |
| `amount_paise` | `PositiveIntegerField` | Amount in integer paise |
| `currency` | `CharField(max_length=3, default="INR")` | Currency code |
| `razorpay_order_id` | `CharField(max_length=100, unique=True)` | Razorpay order ID |
| `razorpay_payment_id` | `CharField(max_length=100, unique=True, null=True, blank=True)` | Razorpay payment ID |
| `razorpay_signature` | `CharField(max_length=255, blank=True)` | Verified HMAC signature |
| `status` | `CharField(max_length=20, choices=Status.choices, default="pending", db_index=True)` | `pending`, `completed`, `failed`, `expired`, `needs_review` |
| `expires_at` | `DateTimeField(db_index=True)` | Seat hold expiration timestamp |
| `verified_at` | `DateTimeField(null=True, blank=True)` | Verification timestamp |
| `review_reason` | `TextField(blank=True)` | Reason when flagged `needs_review` or superseded |
| `created_at` / `updated_at` | `DateTimeField` | Audit timestamps |

- **Constraint**: `UniqueConstraint(fields=["user", "event"], condition=Q(status="pending"), name="unique_pending_payment_per_user_event")`
- **Index**: `Index(fields=["event", "status", "expires_at"], name="payment_event_status_exp_idx")`

---

## Technologies Used

### Backend
- **Python 3.12+** & **Django 6.0.6**
- **Django REST Framework 3.17.1** (API views, serializers, permissions, `PageNumberPagination`)
- **djangorestframework-simplejwt 5.5.1** & **PyJWT 2.13.0** (JWT access and refresh authentication)
- **PostgreSQL** with **psycopg2-binary 2.9.12** (ACID transactions and row-level locking via `SELECT ... FOR UPDATE`)
- **razorpay 2.0.2** (Razorpay order creation, signature verification, and payment fetch)
- **segno 1.6.6** (SVG QR code generation)
- **Resend HTTPS API** (transactional confirmation emails via Python `urllib.request`)
- **django-cors-headers 4.9.0**, **dj-database-url 3.2.0**, **python-dotenv 1.2.4**
- **gunicorn 27.0.1** & **whitenoise 6.12.0** (`CompressedManifestStaticFilesStorage` static file serving)

### Frontend
- **React 19** & **Vite 8**
- **React Router DOM 7** (client-side routing, `ProtectedRoute`, `useSearchParams` URL synchronization)
- **html5-qrcode 2.3.9** (browser camera QR code scanning)
- **Razorpay Checkout JS** (`https://checkout.razorpay.com/v1/checkout.js`)
- **jwt-decode 4** (client-side refresh token expiration checks)
- **Vanilla CSS** (custom responsive design system in `Eventhub-Frontend/src/index.css`)

---

## API Documentation

### Authentication (`/accounts/`)
| Method | Endpoint | Auth | Description | Responses |
| --- | --- | --- | --- | --- |
| `POST` | `/accounts/register/` | Public | Create user (`full_name`, `username`, `email`, `password`, `confirm_password`) | `201`, `400` |
| `POST` | `/accounts/login/` | Public | Obtain JWT pair using `username`, `identifier`, or `email` + `password` → `{ refresh, access }` | `200`, `400`, `401` |
| `POST` | `/accounts/token/refresh/` | Public | Refresh access token (`refresh`) → `{ access }` | `200`, `401` |
| `GET` | `/accounts/profile/` | Bearer JWT | Return current user's `{ username, email, full_name }` | `200`, `401` |

### Events, Registrations & Dashboard (`/events/`)
| Method | Endpoint | Auth | Description | Responses |
| --- | --- | --- | --- | --- |
| `GET` | `/events/` | Public | Paginated list of events (`count`, `next`, `previous`, `results`) | `200`, `400`, `404` |
| `POST` | `/events/create/` | Bearer JWT | Create a new event (`creator` set to `request.user`) | `201`, `400`, `401` |
| `GET` | `/events/my-events/` | Bearer JWT | List events created by the authenticated user | `200`, `401` |
| `GET` | `/events/organizer/dashboard/` | Bearer JWT | Organizer summary (`total_events`, `total_registrations`, `events`) | `200`, `401` |
| `GET` | `/events/<id>/` | Bearer JWT + Creator | Retrieve single event details for creator | `200`, `401`, `403`, `404` |
| `PATCH` | `/events/<id>/` | Bearer JWT + Creator | Partially update event (rejects started events or `capacity < registered_count + active_hold_count`) | `200`, `400`, `401`, `403`, `404` |
| `DELETE` | `/events/<id>/` | Bearer JWT + Creator | Delete event (rejects started events or events with registrations or active seat holds) | `204`, `400`, `401`, `403`, `404` |
| `POST` | `/events/register/` | Bearer JWT | Register current user for a free event (`{ "event": <id> }`), creating `Registration` + `Ticket` | `201`, `400`, `401` |
| `GET` | `/events/my-registrations/` | Bearer JWT | List current user's registrations ordered by event date/time/id | `200`, `401` |
| `DELETE` | `/events/registrations/<id>/` | Bearer JWT + Owner | Cancel a free registration before event starts (marks linked ticket `cancelled`) | `204`, `400`, `401`, `404` |

### Payments & Tickets (`/events/`)
| Method | Endpoint | Auth | Description | Responses |
| --- | --- | --- | --- | --- |
| `POST` | `/events/payments/create-order/` | Bearer JWT | Create or reuse a Razorpay order & temporary seat hold (`{ "event": <id> }`) | `200`, `201`, `400`, `401`, `409`, `502`, `503` |
| `POST` | `/events/payments/verify/` | Bearer JWT | Verify Razorpay signature & payment capture; create `Registration` + `Ticket` | `200`, `400`, `401`, `404`, `409`, `502`, `503` |
| `GET` | `/events/my-tickets/` | Bearer JWT | List current user's tickets with `qr_code` SVG data URI, status, and check-in state | `200`, `401` |
| `POST` | `/events/tickets/check-in/` | Bearer JWT + Creator | Validate and check in a ticket by `{ "token": "...", "event": <optional_id> }` | `200`, `400`, `401`, `403`, `404`, `409` |

#### Query Parameters for `GET /events/`
- `page`: 1-based page number (invalid or out-of-range values return `404`).
- `search`: Case-insensitive substring match against `title` or `description`.
- `date_from` / `date_to`: `YYYY-MM-DD` bounds (`date_from > date_to` returns `400`).
- `free`: `"true"` (`price = 0`) or `"false"` (`price > 0`).
- `upcoming`: `"true"` (after current local date/time) or `"false"`.
- `ordering`: `"date"` (default: `date, time, id`) or `"-date"` (`-date, -time, -id`).

---

## Testing

### Backend Test Suite (PostgreSQL Required)
PostgreSQL is required because SQLite ignores `SELECT ... FOR UPDATE` and cannot verify row-level locking under concurrent transactions. Ensure PostgreSQL is running and the configured DB user can create/drop test databases, then run:

```powershell
# Windows PowerShell (complete Django test suite)
.\venv\Scripts\python.exe manage.py test

# Run 10-thread registration concurrency tests
.\venv\Scripts\python.exe manage.py test events.tests.EventRegistrationConcurrencyTests -v 2

# Run ticket generation & QR API tests
.\venv\Scripts\python.exe manage.py test events.tests.TicketAPITests -v 2

# Run ticket check-in & check-in concurrency tests
.\venv\Scripts\python.exe manage.py test events.tests.TicketCheckInAPITests events.tests.TicketCheckInConcurrencyTests -v 2

# Run confirmation email & organizer dashboard tests
.\venv\Scripts\python.exe manage.py test events.tests.RegistrationConfirmationEmailTests events.tests.OrganizerDashboardAPITests -v 2
```

On macOS/Linux (with the virtual environment activated), use `python manage.py test` with the same arguments.

#### Current Automated Test Coverage
- `accounts.tests.AccountsAuthAPITests`: Registration, login, profile, and JWT refresh flows.
- `events.tests.EventHubAPITests`: Event CRUD, permissions, and registration validation.
- `events.tests.EventRegistrationConcurrencyTests`: Multi-threaded seat locking under `SELECT ... FOR UPDATE`.
- `events.tests.EditEventAPITests` & `DeleteAndMyEventsAPITests`: Creator event updates, capacity guards, and deletion rules.
- `events.tests.EventSearchFilterOrderingAPITests` & `EventPaginationAPITests`: Search, date/free/upcoming filters, ordering, and pagination.
- `events.tests.TicketAPITests`: Atomic ticket generation, QR SVG data URI output, and ticket cancellation on registration cancel.
- `events.tests.TicketCheckInAPITests` & `TicketCheckInConcurrencyTests`: QR token check-in validation, organizer permission checks, duplicate-scan conflict handling, and concurrent check-in locking.
- `events.tests.RegistrationConfirmationEmailTests`: Resend email formatting, atomic deduplication, and non-fatal error handling.
- `events.tests.OrganizerDashboardAPITests`: Single-query dashboard aggregation and organizer data isolation.

> **Note:** Payment order creation and Razorpay verification (`CreatePaymentOrderView`, `VerifyPaymentView`) do not currently have automated unit tests in `events/tests.py`.

### Frontend Verification
```bash
cd Eventhub-Frontend
npm run lint
npm run build
```

### Continuous Integration
GitHub Actions (`.github/workflows/tests.yml`) runs `python manage.py test` against PostgreSQL 16 and `npm run build` for the frontend on pushes and pull requests to `main`.

---

## Deployment and Setup

- **Frontend:** React (Vite) hosted on **Vercel** (`Eventhub-Frontend/vercel.json`)
- **Backend:** Django + Gunicorn (`gunicorn backend.wsgi:application`) hosted on **Render**, serving static assets with **WhiteNoise** (`STATIC_ROOT = BASE_DIR / 'staticfiles'`)
- **Database:** PostgreSQL hosted on **Neon** (configured via `DATABASE_URL` with `ssl_require=True` and `conn_max_age=0`)

### Backend Setup Instructions

1. **Prerequisites**: Python 3.12+ and PostgreSQL running locally.
2. **Create a PostgreSQL database**:
   ```sql
   CREATE DATABASE eventhub_db;
   ```
3. **Create and activate a virtual environment**:
   ```powershell
   # Windows PowerShell
   python -m venv venv
   .\venv\Scripts\Activate.ps1
   ```
   ```bash
   # macOS / Linux
   python -m venv venv
   source venv/bin/activate
   ```
4. **Install Python dependencies**:
   ```bash
   pip install -r requirements.txt
   ```
5. **Configure environment variables**:
   `backend/settings.py` automatically loads a `.env` file from the repository root (`BASE_DIR / '.env'`). Set `DB_PASSWORD`, `DB_USER`, `DB_NAME` (or `DATABASE_URL`), plus `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RESEND_API_KEY` if testing payments or emails locally.
6. **Apply migrations and run the development server**:
   ```bash
   python manage.py migrate
   python manage.py runserver
   ```
   The API will be available at `http://127.0.0.1:8000/`.

### Frontend Setup Instructions

1. **Prerequisites**: Node.js 18+ and npm.
2. **Install dependencies and start the dev server**:
   ```bash
   cd Eventhub-Frontend
   npm install
   npm run dev
   ```
   The frontend runs at `http://localhost:5173/`.
3. **Lint and build for production**:
   ```bash
   npm run lint
   npm run build
   ```

---

## Environment Variable Configuration

All environment variables read by `backend/settings.py` and `Eventhub-Frontend/src/api.js` are listed below with placeholders only.

### Backend (`backend/settings.py`)
| Variable | Default / Fallback | Notes |
| --- | --- | --- |
| `DJANGO_DEBUG` | `True` | Set to `False` in production |
| `DJANGO_SECRET_KEY` | Random dev key when `DJANGO_DEBUG=True` | **Required** when `DJANGO_DEBUG=False` |
| `DJANGO_ALLOWED_HOSTS` | `""` (empty) | Comma-separated hostnames (e.g. `<your-backend-service>.onrender.com`) |
| `DATABASE_URL` | Unset | Overrides `DB_*` variables via `dj_database_url.parse(..., conn_max_age=0, ssl_require=True)` |
| `DB_NAME` | `eventhub_db` | Local PostgreSQL database name (used when `DATABASE_URL` is unset) |
| `DB_USER` | `postgres` | Local PostgreSQL user |
| `DB_PASSWORD` | `""` (empty) | Local PostgreSQL password |
| `DB_HOST` | `localhost` | Local PostgreSQL host |
| `DB_PORT` | `5432` | Local PostgreSQL port |
| `DRF_PAGE_SIZE` | `6` | Page size for `PageNumberPagination` |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated allowed frontend origins |
| `RAZORPAY_KEY_ID` | `""` (empty) | Razorpay Key ID (safe to return in order creation response) |
| `RAZORPAY_KEY_SECRET` | `""` (empty) | Razorpay Key Secret (**backend-only**, never expose to frontend) |
| `SEAT_HOLD_MINUTES` | `10` | Duration of temporary seat hold on pending Razorpay orders |
| `RESEND_API_KEY` | `""` (empty) | Resend API key for confirmation emails |
| `RESEND_FROM_EMAIL` | `EventHub <onboarding@resend.dev>` | Sender address for confirmation emails |
| `DJANGO_LOG_LEVEL` | `INFO` | Logging level for `events` and `accounts` loggers |
| `DJANGO_SECURE_SSL_REDIRECT` | `True` (when `DJANGO_DEBUG=False`) | Redirect HTTP requests to HTTPS in production |
| `DJANGO_SECURE_HSTS_SECONDS` | `0` (when `DJANGO_DEBUG=False`) | HSTS duration in seconds (disabled while `0`) |
| `DJANGO_SECURE_HSTS_INCLUDE_SUBDOMAINS` | `False` | Only read when `DJANGO_DEBUG=False` and `DJANGO_SECURE_HSTS_SECONDS > 0` |
| `DJANGO_SECURE_HSTS_PRELOAD` | `False` | Only read when `DJANGO_DEBUG=False` and `DJANGO_SECURE_HSTS_SECONDS > 0` |

### Frontend (`Eventhub-Frontend/src/api.js`)
| Variable | Default | Notes |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `http://127.0.0.1:8000` | Base URL of the Django backend API (no trailing slash) |

### Production Environment Variable Templates (Placeholders Only)

**Render (Django backend):**
```env
DJANGO_DEBUG=False
DJANGO_SECRET_KEY=<your-django-secret-key>
DJANGO_ALLOWED_HOSTS=<your-backend-service>.onrender.com
DATABASE_URL=postgresql://<db-user>:<db-password>@<neon-host>/<db-name>?sslmode=require
CORS_ALLOWED_ORIGINS=https://<your-frontend-domain>.vercel.app
DRF_PAGE_SIZE=6
RAZORPAY_KEY_ID=<your-razorpay-key-id>
RAZORPAY_KEY_SECRET=<your-razorpay-key-secret>
SEAT_HOLD_MINUTES=10
RESEND_API_KEY=<your-resend-api-key>
RESEND_FROM_EMAIL=EventHub <onboarding@resend.dev>
DJANGO_LOG_LEVEL=INFO
DJANGO_SECURE_SSL_REDIRECT=True
DJANGO_SECURE_HSTS_SECONDS=0
DJANGO_SECURE_HSTS_INCLUDE_SUBDOMAINS=False
DJANGO_SECURE_HSTS_PRELOAD=False
```

**Vercel (React / Vite frontend):**
```env
VITE_API_BASE_URL=https://<your-backend-service>.onrender.com
```
