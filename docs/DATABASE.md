# Database guide

The application uses PostgreSQL 16, SQLAlchemy ORM models, and Alembic migrations. The database is the source of truth for accounts, candidate/resume profiles, interview sessions, questions, answers, violations, and final reports. The Compose service persists its data in the named `postgres-data` volume.

## Responsibilities and source map

| Area | Source |
|---|---|
| ORM base and model registration | [`backend/app/db/base.py`](../backend/app/db/base.py), [`backend/app/models/`](../backend/app/models/) |
| Engine and session factory | [`backend/app/db/session.py`](../backend/app/db/session.py) |
| Alembic configuration | [`database/alembic.ini`](../database/alembic.ini) |
| Alembic environment and revision scripts | [`database/migrations/env.py`](../database/migrations/env.py), [`database/migrations/versions/`](../database/migrations/versions/) |
| Compose PostgreSQL service and volume | [`docker-compose.yml`](../docker-compose.yml) |

## Entity overview

| Table | Purpose and relationships |
|---|---|
| `users` | Account email, display name, Argon2 password hash, and creation time. A user has revocable `user_sessions`. |
| `user_sessions` | Stores the digest of an opaque login token, user ID, creation time, and expiry. |
| `candidates` | Candidate identity and resume file metadata. `owner_user_id` is nullable for legacy/unclaimed rows. A candidate has one extracted `resume_profiles` row and can have multiple interview sessions. |
| `resume_profiles` | Extracted and user-edited skills, experience, education, projects, domain tags, and source/extraction data. |
| `interview_sessions` | Candidate, lifecycle status/timestamps, and optional job role/description. A session contains questions and violations. |
| `questions_asked` | Primary or follow-up question text, category, difficulty, grounding facts, expected concepts, and optional parent-question relationship. |
| `answers` | Transcript, voice-input marker, optional speech-metrics JSON, evaluation state, and current/legacy evaluation data. Each answer belongs to a question. |
| `violations` | Interview integrity events associated with a session. |
| `final_reports` | Persisted report summary and aggregate score. One final report per session. |

Question/answer/report payloads and extracted profile collections use SQLAlchemy JSON columns. The schema uses foreign keys to represent ownership and lifecycle relationships; application routes additionally enforce that signed-in users access only their own data.

## Migration history

Alembic revisions form one linear chain:

| Revision | Purpose |
|---|---|
| `0001_initial_schema` | Initial candidate, resume, interview, question, answer, violation, and report schema. |
| `0002_add_experience_details` | Adds detailed experience fields to the resume profile. |
| `0003_education_answer_eval` | Adds education and structured answer-evaluation fields. |
| `0004_semantic_answer_eval` | Adds semantic evaluation lifecycle and preserves legacy evaluation data. |
| `0005_question_grounding` | Adds question categories/grounding metadata and related context. |
| `0006_user_accounts_ownership` | Adds accounts, server-side login sessions, and nullable candidate ownership. Existing candidates remain unclaimed. |
| `0007_voice_speech_metrics` | Adds voice-answer and speech-metrics persistence. This is the current readiness head. |

Migration scripts are in `database/migrations/versions/`. Schema changes should be made through a new Alembic revision, not by relying on ORM `create_all()` in the running application.

## Configure and migrate

For Compose, copy `.env.example` to `.env` if needed and set local PostgreSQL credentials. The Compose service receives `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD`; the backend connects to the `postgres` service. `DATABASE_URL` is an alternative for non-Compose/local configurations.

From the repository root in PowerShell:

```powershell
docker compose up -d postgres
docker compose run --rm backend alembic current
docker compose run --rm backend alembic upgrade head
docker compose run --rm backend alembic current
```

Then start or rebuild the application with `docker compose up --build -d`. The backend `/ready` endpoint checks connectivity and requires the database to be at `0007_voice_speech_metrics`.

To inspect available revisions:

```powershell
docker compose run --rm backend alembic history
```

To create a migration after changing ORM models, first ensure the database is running and the backend image/dependencies are available:

```powershell
docker compose run --rm backend alembic revision --autogenerate -m "describe the schema change"
```

Review and edit any generated migration before applying it. Autogeneration is a starting point, not a replacement for reviewing data-preservation and nullability behavior.

## Data safety notes

- `docker compose down` stops containers but preserves the named PostgreSQL volume. `docker compose down -v` deletes it; do not use that command when data must be retained.
- Migration `0006_user_accounts_ownership` leaves pre-existing candidates unclaimed; it does not infer a user from old records. Do not bulk-assign them without an explicit, verified ownership process.
- Revisions `0006` and `0007` intentionally do not support downgrade. Take and verify a database backup before schema changes or deployment.
- Resume files are stored separately from PostgreSQL under the local `uploads/` directory in Compose. A database backup alone does not back up those files.
- Treat transcripts, resumes, extracted profiles, authentication records, and reports as private data. Keep `.env`, uploaded files, and backups out of source control.
