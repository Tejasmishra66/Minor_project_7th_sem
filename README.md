# PracticeRoom — Resume Interview Platform

A local full-stack interview-practice application built with React/Vite, FastAPI, PostgreSQL, SQLAlchemy, and Alembic. Candidates can upload and review a resume profile, generate grounded questions, practice by typing or speaking, and review saved reports. Gemini is the default provider for question generation and semantic answer evaluation; the optional local Qwen service can generate questions.

## Component guides

| Guide | Covers |
|---|---|
| [Backend](docs/BACKEND.md) | FastAPI modules, API routes, authentication, AI providers, configuration, and evaluation flow. |
| [Frontend](docs/FRONTEND.md) | React routes, API proxy, dashboard, voice/camera behavior, and frontend tests. |
| [Database](docs/DATABASE.md) | PostgreSQL schema, entity relationships, Alembic revisions, and safe migration workflow. |
| [Architecture](docs/ARCHITECTURE.md) | Service boundaries, data flow, and system-level constraints. |
| [Project audit](docs/PROJECT_AUDIT.md) · [Debugging log](docs/DEBUGGING_LOG.md) | Existing verification evidence and troubleshooting history. |

## Quick start

Requirements: Docker Desktop with the Linux engine and Docker Compose. From the repository root in PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Edit .env and set local PostgreSQL credentials and GEMINI_API_KEY.
docker compose config --quiet
docker compose up -d postgres confidence-service
docker compose run --rm backend alembic upgrade head
docker compose up --build -d
docker compose ps
```

Open the frontend at <http://localhost:5173>. Backend health and readiness are at <http://localhost:8010/health> and <http://localhost:8010/ready>. Readiness requires PostgreSQL at migration revision `0007_voice_speech_metrics`. The Gemini key is needed for live generation/evaluation, not for launching the site.

To stop containers without deleting the database volume, run `docker compose down`. Do not use `docker compose down -v` unless you intend to delete local database data.

## Features

- PDF/DOCX upload with size and file-signature checks, unique stored filenames, and cleanup if database persistence fails.
- Rule-based extraction of a conservative first-line candidate-name candidate, skills, experience, projects, education/certifications, and domains.
- Candidate, profile, session, question, answer, and answer-evaluation persistence.
- Gemini-default question generation with 5, 7, or 10 questions; resume-only interviews omit Role-Specific, while job-targeted interviews include it; local Qwen is optional.
- Question/session retrieval and written-answer submission from the React UI.
- Chrome-compatible browser speech recognition for spoken answers; recognized words stay out of the answer field and are sent to the backend only on submission. Approximate pause and speaking-time metrics are computed locally; raw audio is not retained.
- Optional local camera attention cues; the third distinct warning or hiding the browser tab cancels the active interview and records it in interview history.
- Gemini semantic answer evaluation with six scored dimensions, specific feedback, an illustrative stronger answer, and a bounded optional follow-up.
- Explicit interview completion after every primary question has a saved answer; unanswered optional follow-ups can be skipped.
- Idempotent completion and a persisted, interactive report with filters, expandable question feedback, and selectable evaluation dimensions.

Raw audio/video is not stored. Pause/speaking metrics are approximate descriptions, not confidence or answer-quality scores. Camera attention cues are approximate and can produce false warnings; camera use is optional. This project has not been security-reviewed for public production deployment.

## Architecture

```mermaid
flowchart TD
    C[Candidate] -->|PDF/DOCX| FE[React + Vite :5173]
    FE -->|/api proxy| BE[FastAPI backend :8010]
    BE --> RP[Resume parser]
    BE -->|SQLAlchemy / psycopg| DB[(PostgreSQL :5432)]
    BE --> AI[AI provider interface]
    AI -->|HTTPS; backend-only key| Gemini[Gemini API]
    AI -. optional .->|HTTP| LLM[Local Qwen API :8001]
    LLM --> CPP[llama-cpp-python]
    CPP --> GGUF[Existing Qwen3-0.6B GGUF Q4_K_M]
    BE -->|answer + question/profile context| AI
    BE -. optional diagnostics .-> CS[Confidence service :8002]
```

See the [component guides](#component-guides) and [architecture guide](docs/ARCHITECTURE.md) for responsibilities, relationships, and request flow.

## Project structure

```text
.
├── backend/
│   ├── app/main.py                   Upload, generation, session, question, answer APIs
│   ├── app/core/config.py            Environment settings
│   ├── app/db/{base,session}.py      SQLAlchemy base and connection
│   ├── app/models/{__init__,interview,report,resume,user,violation}.py
│   ├── app/services/{__init__,resume_parser}.py
│   ├── app/services/ai/              Provider interface, Gemini/Qwen adapters, schemas
│   ├── app/{__init__.py}
│   └── requirements.txt
├── confidence-service/
│   ├── app/{__init__,main}.py        Health and literal evidence endpoint
│   └── requirements.txt
├── database/
│   ├── alembic.ini
│   └── migrations/{env.py,script.py.mako,versions/0001_initial_schema.py,
│       versions/0002_add_experience_details.py,versions/0003_add_education_and_answer_evaluation.py,
│       versions/0004_semantic_answer_evaluation.py,versions/0005_question_grounding.py,
│       versions/0006_user_accounts_ownership.py,versions/0007_voice_speech_metrics.py}
├── docs/{ARCHITECTURE,BACKEND,DATABASE,DEBUGGING_LOG,FRONTEND,PROJECT_AUDIT}.md
├── frontend/
│   ├── src/{main.jsx,styles.css,browserSpeech.js,speechMetrics.js,cameraAttention.jsx,...}
│   ├── {index.html,package.json,package-lock.json,vite.config.js}
├── llm-service/
│   ├── app/{__init__,main,question_validation}.py
│   ├── models/qwen3-0.6b-v3-q4_k_m.gguf
│   ├── {requirements.txt,test_inference.py}
├── Minor_project-main/              Nested partial copy (compose, backend, frontend, LLM app)
├── backup_v3_integration/           {requirements.txt,main.py,backend_main.py,
│                                     frontend_main.jsx,Dockerfile.llm}; retained unchanged
├── scripts/check-project.ps1        Tests/build/local service smoke check
├── tests/
│   ├── conftest.py
│   ├── test_{backend_api,confidence_service,llm_question_validation,resume_parser}.py
│   └── fixtures/{resume_alex_doe,resume_priya_shah,resume_sam_lee}.txt
├── transfer/                         Model copy and SHA256SUMS.txt
├── uploads/                           Local resume storage; treat files as private data
├── Dockerfile.{backend,confidence,frontend,llm}
├── docker-compose.yml
├── {.dockerignore,.gitignore,.env.example,package.json,package-lock.json,pytest.ini,
│   requirements-dev.txt,README.md}
```

## Prerequisites and versions

- Python 3.12 in the backend container.
- Node.js 22 and npm for frontend development/tests.
- Docker Desktop with the Linux engine and Docker Compose v2 or newer.
- The existing file `llm-service/models/qwen3-0.6b-v3-q4_k_m.gguf` (396,704,608 bytes; approximately 378.3 MiB).
- Sufficient memory for llama.cpp model loading if you choose the optional local Qwen provider; it is not required for the default Gemini setup.

## Environment configuration

Copy `.env.example` to `.env` and replace the placeholder values. Set `GEMINI_API_KEY` locally; the key is read only by FastAPI and is never exposed to the frontend. Defaults are `AI_PROVIDER=gemini` and `GEMINI_MODEL=gemini-3.5-flash-lite`. Keep `POSTGRES_PASSWORD` and the password embedded in `DATABASE_URL` consistent; URL-encode reserved characters. `.env` is ignored by Git. Do not commit actual credentials.

Compose requires `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD`. The backend builds its SQLAlchemy URL safely from those same values and `DATABASE_HOST=postgres`, keeping backend authentication aligned with PostgreSQL's initialization settings. Optional settings include `LLM_SERVICE_URL`, `CONFIDENCE_SERVICE_URL`, `MODEL_THREADS`, `MODEL_PATH`, and `MAX_UPLOAD_SIZE_BYTES`. A locally run backend may instead use the optional `DATABASE_URL` override and must point to the host-accessible PostgreSQL address.

## Docker setup

From the repository root, after configuring `.env`:

```powershell
docker compose config --quiet
docker compose up -d postgres confidence-service
docker compose run --rm backend alembic current
docker compose run --rm backend alembic history
docker compose run --rm backend alembic upgrade head
docker compose up --build -d
docker compose ps
```

Migration execution is explicit and additive. Existing named volume `postgres-data` is preserved. Never use `docker compose down -v` for routine stopping; it deletes PostgreSQL data. To stop without removing data, run `docker compose down`.

Declared ports: PostgreSQL 5432, optional LLM 8001, confidence 8002, backend 8010, frontend 5173. Readiness requires PostgreSQL at revision `0007_voice_speech_metrics`. Gemini key configuration and confidence service are reported as optional dependencies; startup does not call Gemini or wait for its API. Optional Qwen readiness is also diagnostic rather than a frontend-start gate.

## Database and migrations

Alembic configuration is `database/alembic.ini`; migration scripts live in `database/migrations/versions/`. The backend image sets `ALEMBIC_CONFIG=/app/database/alembic.ini`, so `alembic current`, `alembic history`, and `alembic upgrade head` work from the backend container's `/app` working directory. On the host, use `alembic -c database/alembic.ini ...` from the repository root. `env.py` uses application settings for the database URL and imports the ORM metadata.

Alembic manages PostgreSQL tables for candidates, resume profiles, sessions, questions, answers, integrity violations, and reports. Migration `0002` adds experience details; migration `0003` adds education, question category, and evaluation JSON; migration `0004_semantic_answer_eval` adds interview role/job description and evaluation retry state; migration `0005_question_grounding` adds question citations; migration `0006_user_accounts_ownership` adds account ownership; migration `0007_voice_speech_metrics` adds voice-source metadata and descriptive speech metrics. Existing answer rows are preserved.

Migration `0007_voice_speech_metrics` is additive and forward-only; apply it to the existing database without resetting stored data. Revision identifiers must fit the existing Alembic `version_num VARCHAR(32)`. Never reset the database or run migration downgrades as a troubleshooting shortcut.

## Backend setup

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
$env:DATABASE_URL = "postgresql+psycopg://<user>:<url-encoded-password>@localhost:5432/<database>"
$env:LLM_SERVICE_URL = "http://localhost:8001"
$env:AI_PROVIDER = "gemini"
$env:GEMINI_MODEL = "gemini-3.5-flash-lite"
$env:GEMINI_API_KEY = "<your-key>"
$env:CONFIDENCE_SERVICE_URL = "http://localhost:8002"
$env:PYTHONPATH = (Resolve-Path backend).Path
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --reload --port 8010
```

`GET /health` is liveness. `GET /ready` requires database connectivity and the current migration revision. AI provider key/model configuration and confidence-service health are reported as optional diagnostics and do not block frontend startup. It makes no Gemini request. Safe diagnostic codes never include credentials or candidate data.

## Frontend setup

```powershell
npm --prefix frontend ci
npm --prefix frontend run dev
npm --prefix frontend run build
```

`VITE_API_PROXY_TARGET` controls Vite's development proxy and defaults to `http://127.0.0.1:8010`. Docker Compose serves the production build through Nginx, which proxies `/api` requests to the backend. For browser-specific voice and camera behavior, test in Chrome with microphone and camera permissions enabled.

## AI question generation

The backend uses an internal provider contract. Gemini is the default and calls the Google Generative Language REST API from the backend with `GEMINI_API_KEY` in a request header. Requests ask for JSON matching the question schema; Pydantic validates the response, then backend checks enforce requested count, category distribution, distinctness, skill tags, and overlap with extracted candidate information before any question rows are committed. The setup screen accepts an optional role and job description plus a 5/7/10 question count; resume facts remain the source of grounding. Timeout, quota/rate limit, credential, unavailable-model, invalid-output, and provider failures receive safe responses. Transient network/5xx and malformed/incomplete structured output receive at most one retry. Logs omit resume content and completions.

### Semantic answer evaluation

Answer submission saves the transcript first and promptly returns `in_progress` while a background task evaluates it against the question, category, difficulty, question skills, extracted profile, target role, job description, and submitted answer. The task uses a separate database session; the frontend refreshes session state until the schema-validated Gemini evaluation or an unavailable status is stored. This improves perceived responsiveness, not the model provider's processing time. The API computes the overall score from six dimensions: technical correctness 25%, conceptual understanding 20%, relevance 15%, completeness 15%, practical application 15%, and written clarity 10%. This weighted score is coaching guidance, not a validated psychometric measure. Written clarity does not measure spoken communication, and text answers do not measure confidence.

Provider failures leave the submitted answer stored and mark evaluation unavailable; the UI lets the candidate retry or continue without showing a fabricated score. Repeating the same answer reuses a completed evaluation; an in-progress lease prevents concurrent duplicate calls and permits recovery after a stale request. Gemini does not retry evaluation automatically, reducing duplicate free-tier requests. Empty answers are explicitly persisted with a zero result and no Gemini request. Evaluation settings are `ANSWER_EVALUATION_TIMEOUT_SECONDS` (default 60), `ANSWER_EVALUATION_LEASE_SECONDS` (default 120), and `MAX_FOLLOW_UPS_PER_QUESTION` (default 1, maximum 2).

### Completing an interview and viewing its report

The interview page enables **Complete Interview & View Report** only after every primary question has a saved answer and no answer evaluation is still in progress. Optional follow-ups remain separately stored and evaluated; leaving one unanswered is equivalent to skipping it and never blocks completion or increases the primary question count. `POST /interview/{session_id}/complete` rechecks these conditions on the backend, changes the existing session status to `completed`, and creates or returns the unique persisted `FinalReport`. Repeated completion requests return the same report. `GET /interview/{session_id}/report` serves that report after a page refresh. Its aggregate uses the mean of available, schema-shaped primary-question semantic evaluations; unanswered evaluations are not treated as zero, and no aggregate score is presented if none are available. Follow-up evaluations remain available on the interview session. In camera mode, the third distinct attention warning or a `visibilitychange` to a hidden browser tab calls `POST /interview/{session_id}/cancel`; cancellation is persisted, prevents further answer submissions or completion, and appears in interview history without generating a report.

Voice submissions persist the transcript and approximate pause count, pause duration, and speaking time. The answer API does not return voice transcripts to the frontend. A local Web Audio meter samples microphone activity and discards the raw signal; browser speech recognition may separately use Chrome's speech service. These descriptive metrics are displayed in the interactive report and are not a confidence score. Gemini can optionally return a follow-up. It is persisted as a child question with `is_followup=true` and `parent_question_id` and does not count toward the primary 5/7/10 interview length. The default per-primary limit is one and follow-up questions cannot recursively create more. The existing confidence service is not used to score written answers.

Set `AI_PROVIDER=gemini`, `GEMINI_MODEL=gemini-3.5-flash-lite`, and a private `GEMINI_API_KEY` for live generation/evaluation. Automated provider tests use mocked responses and do not consume API requests.

### Optional local Qwen service

The local Docker image installs the declared `llama-cpp-python==0.3.16` requirement and expects the existing GGUF at `/app/llm-service/models/qwen3-0.6b-v3-q4_k_m.gguf`. It uses CPU inference with a 2048-token context, configurable `MODEL_THREADS` (default 2), and batch 128. Generation is serialized within the process, retried once on output-validation failure, and returns safe errors without raw completions. It never falls back to hardcoded/template questions.

The model artifact and implementation are retained. Default Compose startup does not start or load the model. To opt in, set `AI_PROVIDER=qwen` and `LLM_SERVICE_URL=http://llm-service:8001` in `.env`, then run `docker compose --profile local-llm up -d llm-service`. The repository does not include model training scripts or data.

For a local run, install `llm-service/requirements.txt` in an environment with a compatible C/C++ build toolchain, set `MODEL_PATH` to the existing file's absolute path and `MODEL_THREADS` as desired, then run `python -m uvicorn app.main:app --app-dir llm-service --port 8001`. The confidence API can be started with `python -m uvicorn app.main:app --app-dir confidence-service --port 8002`.

## API endpoints

| Method/path | Request / behavior |
|---|---|
| `GET /health` | Backend liveness. |
| `GET /ready` | Required DB and Alembic head; optional provider and confidence diagnostics. |
| `GET /auth/csrf`, `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET/PUT /auth/me` | CSRF initialization, account/session management, and current-user profile. |
| `GET /dashboard`, `GET /interviews` | Owner-scoped dashboard summary and paginated interview history. |
| `GET /resumes`, `GET/PUT /resumes/{candidate_id}` | List and update the signed-in user’s resume profiles. |
| `POST /resume/upload` | Multipart `file`, PDF/DOCX, max 10 MiB by default; returns extracted profile and candidate/session IDs. |
| `POST /resumes/{candidate_id}/sessions` | Create an interview session for an owned candidate. |
| `POST /interview/generate` | JSON `{ "candidate_id": 1, "session_id": 1, "count": 5, "job_role": "Backend Engineer", "job_description": "..." }`; count may be 5, 7, or 10 and defaults to 5. Repeated generation conflicts. |
| `GET /interview/{session_id}` | Session, candidate/profile, questions, and stored evaluation feedback. |
| `GET /interview/{session_id}/questions` | Stored questions for the session. |
| `POST /interview/{session_id}/answers` | JSON `{ "question_id": 1, "answer": "..." }`; persists the answer and returns promptly with `in_progress` for non-empty answers while evaluation runs. Poll `GET /interview/{session_id}` for completion. |
| Optional Qwen `GET /health`, `POST /generate-questions` | Model readiness and local generation when `AI_PROVIDER=qwen`. |
| Confidence `GET /health`, `POST /evaluate-answer` | Health and literal evidence coverage; no semantic or psychological claims. |

Example successful generation response shape (values illustrative):

```json
{
  "candidate_id": 1,
  "session_id": 1,
  "generator": "gemini",
  "questions": [
    {"id": 1, "question": "How did Python support the project?", "category": "Technical", "difficulty": "medium", "expected_concepts": ["Python"], "skill_tags": ["Python"]}
  ]
}
```

The runtime response contains exactly the requested number of questions. The JSON snippet is a schema example, not a claim about actual model output.

An answer response has `evaluation_status` set to `completed`, `unavailable`, or `in_progress`. Only completed evaluations include a score; unavailable results retain the answer and return a safe retry message. Example completed evaluation shape (illustrative):

```json
{
  "id": 21,
  "question_id": 4,
  "evaluation_status": "completed",
  "evaluation": {
    "technical_correctness": 8,
    "conceptual_understanding": 7,
    "relevance": 9,
    "completeness": 6,
    "practical_application": 7,
    "communication_clarity": 8,
    "overall_score": 7.5,
    "strengths": ["Explained the request-validation approach"],
    "missing_concepts": ["Failure recovery detail"],
    "technical_inaccuracies": [],
    "improvement_suggestions": ["Explain how you would test the failure path."],
    "stronger_answer_example": "I would validate input, handle failures, and test recovery behavior.",
    "summary": "Relevant understanding, with room to expand the failure-handling explanation.",
    "follow_up_recommended": true,
    "follow_up_question": "How would you test recovery from that failure?"
  },
  "message": null,
  "follow_up_question": {"id": 22, "question": "How would you test recovery from that failure?", "is_followup": true}
}
```

## Tests

```powershell
python -m pip install -r requirements-dev.txt
$env:PYTHONPATH = (Resolve-Path backend).Path
python -m pytest -q
npm --prefix frontend test
npm --prefix frontend run build
```

Install backend development dependencies from `requirements-dev.txt` before running the Python tests. Frontend tests use the project’s npm scripts. Provider tests generally mock upstream calls; a successful test run does not imply live Gemini quota or camera/microphone permissions are available.

## Troubleshooting

- **Alembic cannot find its config:** backend image sets `ALEMBIC_CONFIG=/app/database/alembic.ini`; on the host use `alembic -c database/alembic.ini ...`.
- **Alembic version value too long:** migration revision identifiers must be at most 32 characters for the current `alembic_version` column.
- **PostgreSQL password authentication fails although Compose variables match:** a persistent PGDATA volume retains the role password from initialization; reconcile the existing role credential deliberately with the configured secret without resetting the volume.
- **Compose says required variables are missing:** copy `.env.example` to `.env`, replace placeholders, and keep the DB URL password in sync.
- **Backend readiness is unhealthy:** inspect sanitized service health and apply Alembic `upgrade head`. For Gemini, configure `GEMINI_API_KEY`; for Qwen, start the optional `local-llm` profile and confirm the model loaded.
- **`llama-cpp-python` build fails on Windows:** install a compatible native C/C++ toolchain or use the provided Linux Docker image where supported; do not swap to an external API or another model.
- **Question generation returns an error:** check for a configured `GEMINI_API_KEY`, model availability, free-tier quota, and candidate profile signal. Provider logs record status/timing without candidate content; no fallback questions are generated.
- **`pytest` cannot import `app`:** run from repository root with `PYTHONPATH` set to `backend` as shown.

## Security and known limitations

- Accounts use Argon2 password hashing, revocable server-side sessions, an HttpOnly session cookie, and CSRF validation. This implementation is a local product foundation and has not been security-reviewed for public production deployment.
- Existing candidate rows from before account ownership was added remain unclaimed. New accounts do not automatically claim or expose those rows.
- Resume parsing and candidate-name extraction are heuristic. Review extracted information before relying on it.
- Browser speech recognition may use Chrome’s speech service. Transcript text is stored in the backend but is not returned by interview retrieval for voice answers. Raw audio is not uploaded or persisted; pause and speaking metrics are approximate.
- Camera frames are processed locally for approximate face/head-direction cues and are not recorded or sent to Gemini. Cues can be inaccurate; the third distinct warning or hiding the active interview tab cancels the session.
- Email verification, password reset, account recovery, rate limiting, recruiter reporting, durable distributed background jobs, and production object storage for resume uploads are not implemented.
- For a public deployment, configure HTTPS and secure cookies, durable file storage, managed PostgreSQL, background-job reliability, monitoring, backups, rate limits, and a security review.
