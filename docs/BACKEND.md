# Backend guide

The backend is a FastAPI service that handles accounts, resume intake, interview orchestration, AI-provider calls, answer evaluation, and persisted reports. In Docker Compose it listens on port `8010`.

## Responsibilities and source map

| Area | Source |
|---|---|
| Application, routes, request validation, and response schemas | [`backend/app/main.py`](../backend/app/main.py) |
| Environment-backed settings | [`backend/app/core/config.py`](../backend/app/core/config.py) |
| SQLAlchemy engine and request-scoped sessions | [`backend/app/db/session.py`](../backend/app/db/session.py) |
| Passwords, sessions, CSRF, and ownership dependencies | [`backend/app/services/auth.py`](../backend/app/services/auth.py) |
| AI-provider interface and provider selection | [`backend/app/services/ai/`](../backend/app/services/ai/) |
| Resume extraction | [`backend/app/services/resume_parser.py`](../backend/app/services/resume_parser.py) |
| API, authentication, and service tests | [`tests/`](../tests/) |

For service-level data flow, see [`ARCHITECTURE.md`](ARCHITECTURE.md). Database tables and migration procedures are in [`DATABASE.md`](DATABASE.md).

## API overview

Interactive OpenAPI documentation is available at <http://localhost:8010/docs> when the service is running.

| Endpoint | Purpose |
|---|---|
| `GET /health`, `GET /ready` | Liveness and dependency/migration readiness. |
| `GET /auth/csrf`, `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET/PUT /auth/me` | CSRF setup and account/session management. |
| `GET /dashboard`, `GET /interviews` | Owner-scoped dashboard data and interview history. |
| `GET /resumes`, `GET/PUT /resumes/{candidate_id}`, `GET /resumes/{candidate_id}/file` | Resume listing, profile review/edit, and authorized file retrieval. |
| `POST /resume/upload` | Upload a PDF or DOCX resume, extract a profile, and create its initial interview session. |
| `POST /resumes/{candidate_id}/sessions` | Create another interview session for an owned candidate. |
| `POST /interview/generate` | Generate 5, 7, or 10 grounded questions for a session. |
| `GET /interview/{session_id}`, `GET /interview/{session_id}/questions` | Retrieve an owned interview and its questions/answer state. |
| `POST /interview/{session_id}/answers` | Persist an answer and start semantic evaluation. Voice answers can include speech metrics. |
| `POST /interview/{session_id}/complete`, `POST /interview/{session_id}/cancel` | Complete a ready interview or cancel an active one. |
| `GET /interview/{session_id}/report` | Retrieve the persisted report for a completed interview. |

All interview, resume, history, and report access is scoped to the signed-in user. The older `candidates.owner_user_id` column is nullable for compatibility; unowned legacy rows are not automatically attached to new accounts.

## Authentication and request security

- Passwords are hashed with Argon2. The browser receives an opaque HttpOnly session cookie; PostgreSQL stores the token digest and expiry, not the raw session token.
- Mutating requests use a CSRF token and same-origin validation. The frontend obtains it from `GET /auth/csrf` and sends it in the `X-CSRF-Token` header.
- Configure `APP_ORIGIN` to the exact browser origin. Local Compose uses `http://localhost:5173`; set `AUTH_COOKIE_SECURE=true` when serving over HTTPS.
- CORS allows the configured origin and credentials. Do not expose the local HTTP configuration directly to the public internet.

## AI providers and evaluation lifecycle

`AI_PROVIDER` selects the backend provider. The default is `gemini`, using `GEMINI_MODEL` (default `gemini-3.5-flash-lite`) and the backend-only `GEMINI_API_KEY`. The optional `qwen` provider delegates question generation to the local LLM service; it does not provide semantic answer evaluation. The local model can be memory- and CPU-intensive.

Question generation validates the AI response and grounding information before persisting questions. Resume-only generation avoids job-fit questions; role-targeted generation uses the supplied job context. A session with saved questions cannot be regenerated; create a new session instead.

For nonempty answers, the API stores the transcript and an `in_progress` evaluation state, then returns without waiting for the full semantic evaluation. FastAPI `BackgroundTasks` evaluates the answer and persists the result using a separate database session. The frontend polls for completion. This reduces perceived request latency but does not make model inference faster; the task is in-process, not a durable queue, so production deployments requiring job recovery should add durable job processing.

Voice-answer transcripts are stored in the backend for evaluation and reporting, but are omitted from interview retrieval payloads. The backend stores descriptive speech metrics, not raw audio. Metrics are approximate and must not be interpreted as confidence or hiring scores.

## Configuration

The application reads `.env` from the process working directory. Compose passes settings to the backend container. See [`.env.example`](../.env.example) and [the Compose file](../docker-compose.yml); keep the actual `.env` file private.

| Setting | Purpose |
|---|---|
| `DATABASE_URL` | Optional complete SQLAlchemy URL. If omitted, the backend builds it from `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DATABASE_HOST`, and `DATABASE_PORT`. |
| `AI_PROVIDER` | `gemini` (default) or `qwen`. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini credentials and model selection. Keep the key server-side. |
| `LLM_SERVICE_URL`, `MODEL_PATH`, `MODEL_THREADS` | Optional local Qwen service configuration. |
| `CONFIDENCE_SERVICE_URL` | Confidence service endpoint used for service diagnostics/features. |
| `APP_ORIGIN`, `AUTH_COOKIE_SECURE` | Browser origin checks, CORS, and secure-cookie behavior. |
| `UPLOAD_DIR`, `MAX_UPLOAD_SIZE_BYTES` | Resume file storage path and upload limit; default limit is 10 MiB. |
| `ANSWER_EVALUATION_TIMEOUT_SECONDS`, `ANSWER_EVALUATION_LEASE_SECONDS` | Evaluation timeout and stale-evaluation recovery settings. |
| `AUTH_SESSION_TTL_SECONDS` | Server-side session lifetime. |

In Compose, uploaded files are stored under the repository’s `uploads/` directory. It is local storage, not a production-grade object store.

## Run and verify

From the repository root in PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Edit .env and set local PostgreSQL credentials and GEMINI_API_KEY.
docker compose config --quiet
docker compose up -d postgres confidence-service
docker compose run --rm backend alembic upgrade head
docker compose up --build -d
docker compose ps
Invoke-RestMethod http://localhost:8010/health
Invoke-RestMethod http://localhost:8010/ready
```

`/ready` requires database connectivity and Alembic head `0007_voice_speech_metrics`. Gemini and the confidence service can have separate readiness diagnostics; inspect the response and service logs if they are unavailable.

Run backend tests from the repository root after installing the development requirements:

```powershell
python -m pip install -r requirements-dev.txt
$env:PYTHONPATH = (Resolve-Path backend).Path
python -m pytest -q
```

## Operational cautions

- Run migrations explicitly before expecting `/ready` to pass. See [`DATABASE.md`](DATABASE.md).
- Do not use `docker compose down -v` to stop the stack; `-v` removes the PostgreSQL data volume.
- Keep credentials, uploaded resumes, and the local `.env` out of source control.
- The application has not been security-reviewed for public production deployment.
