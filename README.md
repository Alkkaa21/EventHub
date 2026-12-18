# EventHub

EventHub is a full-stack event discovery, creation, and registration platform built with **Django REST Framework**, **PostgreSQL**, and **React**. Users can browse upcoming and past events with search, filtering, sorting, and pagination; register for or cancel attendance with concurrency-safe seat management; and create, edit, or delete their own events.

---

## Technologies Used

### Backend
- **Python 3.14** & **Django 6.0.6**
- **Django REST Framework 3.17.1** (API views, serializers, permissions, `PageNumberPagination`)
- **djangorestframework-simplejwt 5.5.1** (JWT access and refresh authentication)
- **PostgreSQL** with **psycopg2-binary 2.9.12** (ACID transactions and row-level locking via `SELECT ... FOR UPDATE`)
- **django-cors-headers 4.9.0**

### Frontend
- **React 19** & **Vite 8**
- **React Router DOM 7** (client-side routing, `ProtectedRoute`, `useSearchParams` URL synchronization)
- **jwt-decode 4** (client-side refresh token expiration checks)
- **Vanilla CSS** (custom responsive design system in `Eventhub-Frontend/src/index.css`)

---

## Features

- **JWT Authentication & Session Recovery**: Login with access/refresh tokens, automatic transparent access-token refresh with in-flight request deduplication (`apiFetch`), and automatic redirect with session-expired notification when refresh fails.
- **Event Discovery with Pagination**: Paginated event catalog (`PAGE_SIZE = 6`) with deterministic ordering (`date`, `time`, `id`), Previous/Next navigation, and page/filter state synchronized in URL query parameters.
- **Search, Filtering & Sorting**: Debounced search across event title and description, date range filtering (`date_from`, `date_to`), `free` and `upcoming` toggles, and ascending/descending date ordering.
- **Concurrency-Safe Registration & Seat Management**: Pessimistic row-level locking (`select_for_update()`) inside `transaction.atomic()` prevents overselling the last available seat under simultaneous registration requests, backed by a database `UniqueConstraint` preventing duplicate registrations.
- **Creator Event Management**: Create events, edit upcoming events (preserving capacity >= current registrations), and delete events that have not started and have no active registrations.
- **My Registrations & Cancellation**: View registered events and cancel registrations before an event starts, freeing seats safely under lock.
- **Consistent UI States**: Skeleton loading cards, inline spinners, empty states, standardized error banners with **Try Again** / **Go to Page 1** recovery actions, and responsive mobile/desktop layouts.

---

## Application Architecture

```text
Eventhub/
├── backend/                  # Django project configuration (settings.py, urls.py)
├── accounts/                 # Authentication & user profile app (JWT login, register, profile)
├── events/                   # Core event & registration domain (models, serializers, views, permissions, tests)
├── Eventhub-Frontend/        # React + Vite single-page application
│   └── src/
│       ├── api.js            # Centralized API_BASE and apiFetch wrapper with JWT refresh
│       ├── errors.js         # Standardized ApiError parsing and session-notice helpers
│       ├── components/       # Navbar, ProtectedRoute
│       └── pages/            # Login, Events, MyEvents, MyRegistrations, CreateEvent
└── manage.py
```

### Request & Data Flow
1. The React SPA routes requests through `apiFetch` in `Eventhub-Frontend/src/api.js`, attaching `Authorization: Bearer <access>`.
2. On `401 Unauthorized`, `apiFetch` calls `/accounts/token/refresh/` once (sharing one `refreshPromise` across concurrent requests) and retries the original request.
3. DRF views validate input through serializers, enforce object/route permissions (`IsAuthenticated`, `IsEventCreator`), execute ORM queries (annotated to avoid N+1 queries), and return JSON responses parsed uniformly by `errors.js` on non-2xx statuses.

---

## Database Models and Relationships

Defined in `events/models.py` using Django's built-in `django.contrib.auth.models.User`:

### `Event`
| Field | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BigAutoField` (PK) | Used as secondary tie-breaker for deterministic ordering |
| `creator` | `ForeignKey(User, on_delete=CASCADE, related_name="events")` | One user can create many events |
| `title` | `CharField(max_length=200)` | Event title |
| `description` | `TextField` | Event description |
| `date` | `DateField(db_index=True)` | Indexed for filtering and sorting |
| `time` | `TimeField` | Event start time |
| `venue` | `CharField(max_length=255)` | Event location |
| `capacity` | `IntegerField(validators=[MinValueValidator(1)])` | Minimum capacity is 1 |
| `price` | `DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])` | `0.00` for free events |
| `created_at` | `DateTimeField(auto_now_add=True)` | Creation timestamp |

- `Meta.ordering = ["date", "time", "id"]`

### `Registration`
| Field | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BigAutoField` (PK) | Primary key |
| `user` | `ForeignKey(User, on_delete=CASCADE)` | Attendee |
| `event` | `ForeignKey(Event, on_delete=CASCADE)` | Registered event |
| `registered_at` | `DateTimeField(auto_now_add=True)` | Registration timestamp |

- **Constraint**: `UniqueConstraint(fields=["user", "event"], name="unique_user_event_registration")` prevents duplicate registrations at the database level.

---

## Backend Setup Instructions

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
   pip install django djangorestframework djangorestframework-simplejwt django-cors-headers psycopg2-binary
   ```
5. **Apply migrations and run the development server**:
   ```bash
   python manage.py migrate
   python manage.py runserver
   ```
   The API will be available at `http://127.0.0.1:8000/`.

---

## Frontend Setup Instructions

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

`backend/settings.py` and `Eventhub-Frontend/src/api.js` provide local development defaults and read optional environment variables:

### Backend (`backend/settings.py`)
| Variable | Default | Description |
| --- | --- | --- |
| `DJANGO_SECRET_KEY` | dev insecure key | Django cryptographic secret key |
| `DJANGO_DEBUG` | `True` | Set to `False` in production |
| `DJANGO_ALLOWED_HOSTS` | `""` (empty) | Comma-separated hostnames (e.g., `localhost,127.0.0.1`) |
| `DB_NAME` | `eventhub_db` | PostgreSQL database name |
| `DB_USER` | `postgres` | PostgreSQL user |
| `DB_PASSWORD` | `***REMOVED_DB_PASSWORD***` | PostgreSQL password |
| `DB_HOST` | `localhost` | PostgreSQL host |
| `DB_PORT` | `5432` | PostgreSQL port |
| `DRF_PAGE_SIZE` | `6` | Page size for `PageNumberPagination` |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated allowed frontend origins |

### Frontend (`Eventhub-Frontend/.env`)
| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `http://127.0.0.1:8000` | Base URL of the Django backend API |

---

## API Endpoint Documentation

### Authentication (`/accounts/`)
| Method | Endpoint | Auth | Description | Responses |
| --- | --- | --- | --- | --- |
| `POST` | `/accounts/register/` | Public | Create user (`username`, `email`, `password`) | `201 Created`, `400 Bad Request` |
| `POST` | `/accounts/login/` | Public | Obtain JWT pair (`username`, `password`) -> `{ access, refresh }` | `200 OK`, `400 Bad Request`, `401 Unauthorized` |
| `POST` | `/accounts/token/refresh/` | Public | Refresh access token (`refresh`) -> `{ access }` | `200 OK`, `401 Unauthorized` |
| `GET` | `/accounts/profile/` | Bearer JWT | Return current user's `username` | `200 OK`, `401 Unauthorized` |

### Events & Registrations (`/events/`)
| Method | Endpoint | Auth | Description | Responses |
| --- | --- | --- | --- | --- |
| `GET` | `/events/` | Public | Paginated list of events (`count`, `next`, `previous`, `results`) | `200 OK`, `400 Bad Request`, `404 Not Found` (invalid page) |
| `POST` | `/events/create/` | Bearer JWT | Create a new event (`creator` set to `request.user`) | `201 Created`, `400 Bad Request`, `401 Unauthorized` |
| `GET` | `/events/my-events/` | Bearer JWT | List events created by the authenticated user | `200 OK`, `401 Unauthorized` |
| `GET` | `/events/<id>/` | Bearer JWT + Creator | Retrieve single event details for creator | `200 OK`, `401`, `403 Forbidden`, `404 Not Found` |
| `PATCH` | `/events/<id>/` | Bearer JWT + Creator | Partially update event (rejects started events or `capacity < registered_count`) | `200 OK`, `400`, `401`, `403`, `404` |
| `DELETE` | `/events/<id>/` | Bearer JWT + Creator | Delete event (rejects started events or events with registrations) | `204 No Content`, `400`, `401`, `403`, `404` |
| `POST` | `/events/register/` | Bearer JWT | Register current user for `{ "event": <id> }` | `201 Created`, `400 Bad Request`, `401 Unauthorized` |
| `GET` | `/events/my-registrations/` | Bearer JWT | List current user's registrations ordered by event date/time/id | `200 OK`, `401 Unauthorized` |
| `DELETE` | `/events/registrations/<id>/` | Bearer JWT + Owner | Cancel registration before event starts | `204 No Content`, `400`, `401`, `404 Not Found` |

#### Query Parameters for `GET /events/`
- `page`: 1-based page number (invalid or out-of-range values return `404`).
- `search`: Case-insensitive substring match against `title` or `description`.
- `date_from` / `date_to`: `YYYY-MM-DD` bounds (`date_from > date_to` returns `400`).
- `free`: `"true"` (price = 0) or `"false"` (price > 0).
- `upcoming`: `"true"` (after current local date/time) or `"false"`.
- `ordering`: `"date"` (default: `date, time, id`) or `"-date"` (`-date, -time, -id`).

---

## Authentication Flow

1. **Sign In**: `Login.jsx` submits credentials to `POST /accounts/login/`. On `200 OK`, `access` (30 min lifetime) and `refresh` (1 day lifetime) JWTs are stored in `localStorage`.
2. **Route Guarding**: `ProtectedRoute.jsx` decodes the `refresh` token with `jwt-decode`. If missing or expired, tokens are cleared (with a session-expired notice stored in `sessionStorage` if a token had been present) and the user is redirected to `/`.
3. **Automatic Refresh**: When `apiFetch` receives `401` on an API call, it calls `refreshAccessToken()`, sharing one in-flight `refreshPromise` so simultaneous `401` responses trigger only one `/accounts/token/refresh/` request.
4. **Retry or Logout**: If refresh succeeds, the original request is retried once with the new `access` token. If refresh fails (or the retried request still returns `401`), `clearSessionAndRedirect()` clears `localStorage`, saves the session-expired notice, and redirects to `/`, where `Login.jsx` displays it.

---

## Event Registration & Capacity Management Design

Concurrent registrations for a last seat create a classic **check-then-act race condition** under PostgreSQL's default `READ COMMITTED` isolation level: two transactions can both count `0` registrations for an event with `capacity = 1` and both insert a row, overselling the event.

EventHub prevents this using **pessimistic row-level locking**:
1. `RegistrationSerializer.validate()` performs fast pre-checks (duplicate registration, event not started, capacity available).
2. `RegistrationSerializer.create()` opens `with transaction.atomic():` and acquires an exclusive row lock on the target `Event` via `Event.objects.select_for_update().get(pk=event_id)`.
3. Any concurrent registration, event update (`EventDetailUpdateView.patch`), event deletion (`EventDetailUpdateView.delete`), or cancellation (`CancelRegistrationView.delete`) targeting that same `Event` blocks until the lock holder commits or rolls back.
4. While holding the lock, `create()` re-counts `Registration` rows and inserts the new `Registration`, with `except IntegrityError` catching any `unique_user_event_registration` constraint violation.

> **Why PostgreSQL is required for concurrency testing**: SQLite uses file/database-level locking and ignores `SELECT ... FOR UPDATE`, so it cannot demonstrate or verify PostgreSQL row-level locking under multi-threaded concurrent transactions.

---

## Testing Instructions

### Backend Test Suite (PostgreSQL Required)
Ensure PostgreSQL is running and the configured DB user can create/drop test databases (`test_eventhub_db`), then run:

```powershell
# Run the complete Django test suite
.\venv\Scripts\python.exe manage.py test

# Run only the 10-thread concurrency test
.\venv\Scripts\python.exe manage.py test events.tests.EventRegistrationConcurrencyTests -v 2

# Run pagination tests
.\venv\Scripts\python.exe manage.py test events.tests.EventPaginationAPITests -v 2
```

### Frontend Verification
```bash
cd Eventhub-Frontend
npm run lint
npm run build
```
