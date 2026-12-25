# EventHub

EventHub is a full-stack event discovery, creation, and registration platform built with **Django REST Framework**, **PostgreSQL**, and **React**. Users can register and sign in with JWT authentication; browse upcoming and past events with search, filtering, sorting, and pagination; register for or cancel attendance with concurrency-safe seat management; and create, edit, or delete their own events.

---

## Live Demo

- **Frontend:** [https://event-hub-nu-five.vercel.app](https://event-hub-nu-five.vercel.app)

> **Note:** The backend is hosted on Render's free plan, so it spins down after periods of inactivity. The first request after inactivity may take about a minute to wake up.

---

## Deployment

- **Frontend:** React (Vite) hosted on **Vercel**
- **Backend:** Django + Gunicorn (`gunicorn backend.wsgi:application`) hosted on **Render**, serving static assets with **WhiteNoise** (`STATIC_ROOT = BASE_DIR / 'staticfiles'`)
- **Database:** PostgreSQL hosted on **Neon** (configured via `DATABASE_URL` with `ssl_require=True` and `conn_max_age=0`)

---

## Technologies Used

### Backend
- **Python 3.12+** & **Django 6.0.6**
- **Django REST Framework 3.17.1** (API views, serializers, permissions, `PageNumberPagination`)
- **djangorestframework-simplejwt 5.5.1** (JWT access and refresh authentication)
- **PostgreSQL** with **psycopg2-binary 2.9.12** (ACID transactions and row-level locking via `SELECT ... FOR UPDATE`)
- **django-cors-headers 4.9.0**
- **dj-database-url 3.2.0** (`DATABASE_URL` parsing for production databases)
- **python-dotenv 1.2.4** (loading `.env` from the repository root)
- **gunicorn 27.0.1** (WSGI server for production)
- **whitenoise 6.12.0** (`CompressedManifestStaticFilesStorage` static file serving)

### Frontend
- **React 19** & **Vite 8**
- **React Router DOM 7** (client-side routing, `ProtectedRoute`, `useSearchParams` URL synchronization)
- **jwt-decode 4** (client-side refresh token expiration checks)
- **Vanilla CSS** (custom responsive design system in `Eventhub-Frontend/src/index.css`)

---

## Features

- **Account Registration & JWT Authentication**: Register with full name, username, email, and password (validated with Django password validators and confirmation check). Log in using either username or email with an optional "Remember me" toggle (`localStorage` when checked, `sessionStorage` when unchecked). Includes transparent access-token refresh with in-flight request deduplication (`apiFetch`) and redirect with a session-expired notice when refresh fails.
- **Event Discovery with Pagination**: Paginated event catalog (`PAGE_SIZE = 6`) with deterministic ordering (`date`, `time`, `id`), Previous/Next navigation, and page/filter state synchronized in URL query parameters.
- **Search, Filtering & Sorting**: Debounced (300 ms) search across event title and description, date range filtering (`date_from`, `date_to`), `free` and `upcoming` toggles, and ascending/descending date ordering.
- **Concurrency-Safe Registration & Seat Management**: Pessimistic row-level locking (`select_for_update()`) inside `transaction.atomic()` prevents overselling the last available seat under simultaneous registration requests, backed by a database `UniqueConstraint` preventing duplicate registrations.
- **Creator Event Management**: Create events, edit upcoming events (preserving `capacity >= registered_count`), and delete events that have not started and have no active registrations.
- **My Registrations & Cancellation**: View registered events and cancel registrations before an event starts, freeing seats safely under lock.
- **Consistent UI States**: Skeleton loading cards, inline spinners, empty states, standardized error banners with **Try Again** / **Go to Page 1** recovery actions, and responsive mobile/desktop layouts.

> **Scope note:** EventHub handles event listings and registration records only. Payment processing, QR tickets, and email notifications are not implemented.

---

## Application Architecture

```text
Eventhub/
├── backend/                  # Django project configuration (settings.py, urls.py, wsgi.py, asgi.py)
├── accounts/                 # Authentication & user profile app (JWT login, register, profile)
├── events/                   # Core event & registration domain (models, serializers, views, permissions, tests)
├── Eventhub-Frontend/        # React + Vite single-page application
│   └── src/
│       ├── api.js            # Centralized API_BASE and apiFetch wrapper with JWT refresh
│       ├── errors.js         # Standardized ApiError parsing and session-notice helpers
│       ├── components/       # Navbar, ProtectedRoute
│       └── pages/            # Login, Register, Events, MyEvents, MyRegistrations, CreateEvent
├── manage.py
└── requirements.txt
```

### Request & Data Flow
1. The React SPA routes authenticated API requests through `apiFetch` in `Eventhub-Frontend/src/api.js`, attaching `Authorization: Bearer <access>`.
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
| `price` | `DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])` | `0.00` for free events (display/filtering price only; no payment processing) |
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
   pip install -r requirements.txt
   ```
5. **Configure environment variables (optional for local defaults)**:
   `backend/settings.py` automatically loads a `.env` file from the repository root (`BASE_DIR / '.env'`). Set `DB_PASSWORD`, `DB_USER`, `DB_NAME`, etc. (or `DATABASE_URL`) as needed for your local PostgreSQL instance.
6. **Apply migrations and run the development server**:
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

All environment variables read by `backend/settings.py` and `Eventhub-Frontend/src/api.js` are listed below with placeholders only.

### Backend (`backend/settings.py`)
| Variable | Default / Fallback | Notes |
| --- | --- | --- |
| `DJANGO_DEBUG` | `True` | Set to `False` in production |
| `DJANGO_SECRET_KEY` | Random dev key when `DJANGO_DEBUG=True` | **Required** when `DJANGO_DEBUG=False` (raises `ImproperlyConfigured` otherwise) |
| `DJANGO_ALLOWED_HOSTS` | `""` (empty) | Comma-separated hostnames (e.g. `<your-backend-service>.onrender.com`) |
| `DATABASE_URL` | Unset | When set, overrides the `DB_*` variables below via `dj_database_url.parse(..., conn_max_age=0, ssl_require=True)` |
| `DB_NAME` | `eventhub_db` | Local PostgreSQL database name (used when `DATABASE_URL` is unset) |
| `DB_USER` | `postgres` | Local PostgreSQL user |
| `DB_PASSWORD` | `""` (empty) | Local PostgreSQL password |
| `DB_HOST` | `localhost` | Local PostgreSQL host |
| `DB_PORT` | `5432` | Local PostgreSQL port |
| `DRF_PAGE_SIZE` | `6` | Page size for `PageNumberPagination` |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated allowed frontend origins |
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
DJANGO_SECURE_SSL_REDIRECT=True
DJANGO_SECURE_HSTS_SECONDS=0
DJANGO_SECURE_HSTS_INCLUDE_SUBDOMAINS=False
DJANGO_SECURE_HSTS_PRELOAD=False
```

**Vercel (React / Vite frontend):**
```env
VITE_API_BASE_URL=https://<your-backend-service>.onrender.com
```

---

## API Endpoint Documentation

### Authentication (`/accounts/`)
| Method | Endpoint | Auth | Description | Responses |
| --- | --- | --- | --- | --- |
| `POST` | `/accounts/register/` | Public | Create user (`full_name`, `username`, `email`, `password`, `confirm_password`) | `201 Created`, `400 Bad Request` |
| `POST` | `/accounts/login/` | Public | Obtain JWT pair using `username`, `identifier`, or `email` plus `password` -> `{ refresh, access }` | `200 OK`, `400 Bad Request`, `401 Unauthorized` |
| `POST` | `/accounts/token/refresh/` | Public | Refresh access token (`refresh`) -> `{ access }` | `200 OK`, `401 Unauthorized` |
| `GET` | `/accounts/profile/` | Bearer JWT | Return current user's `{ username, email, full_name }` | `200 OK`, `401 Unauthorized` |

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

1. **Sign In**: `Login.jsx` submits credentials (username or email, sent as `username`, plus `password`) to `POST /accounts/login/`. On `200 OK`, `access` (30 min lifetime) and `refresh` (1 day lifetime) JWTs are stored in `localStorage` when "Remember me" is checked (the default) or `sessionStorage` when unchecked.
2. **Route Guarding**: `ProtectedRoute.jsx` decodes the `refresh` token with `jwt-decode`. If missing or expired, tokens are cleared (with a session-expired notice stored in `sessionStorage` if a token had been present) and the user is redirected to `/`.
3. **Automatic Refresh**: When `apiFetch` receives `401` on an API call, it calls `refreshAccessToken()`, sharing one in-flight `refreshPromise` so simultaneous `401` responses trigger only one `/accounts/token/refresh/` request.
4. **Retry or Logout**: If refresh succeeds, the original request is retried once with the new `access` token. If refresh fails (or the retried request still returns `401`), `clearSessionAndRedirect()` clears stored tokens, saves the session-expired notice, and redirects to `/`, where `Login.jsx` displays it.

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
# Windows PowerShell (complete Django test suite)
.\venv\Scripts\python.exe manage.py test

# Run only the 10-thread concurrency test
.\venv\Scripts\python.exe manage.py test events.tests.EventRegistrationConcurrencyTests -v 2

# Run pagination tests
.\venv\Scripts\python.exe manage.py test events.tests.EventPaginationAPITests -v 2
```

On macOS/Linux (with the virtual environment activated), use `python manage.py test` with the same arguments.

### Frontend Verification
```bash
cd Eventhub-Frontend
npm run lint
npm run build
```
