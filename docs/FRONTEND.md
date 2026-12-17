# Frontend guide

The frontend is a React 18 single-page application built with Vite. It provides public information pages, account flows, resume/profile management, interview preparation and practice, history, and persisted reports.

## Responsibilities and source map

| Area | Source |
|---|---|
| Application routes, auth context, API client, page behavior | [`frontend/src/main.jsx`](../frontend/src/main.jsx) |
| Visual system and responsive layouts | [`frontend/src/styles.css`](../frontend/src/styles.css) |
| Interview question navigation | [`frontend/src/interviewNavigation.js`](../frontend/src/interviewNavigation.js) |
| Browser speech recognition and speech output | [`frontend/src/browserSpeech.js`](../frontend/src/browserSpeech.js) |
| Local pause/speaking metrics | [`frontend/src/speechMetrics.js`](../frontend/src/speechMetrics.js) |
| Local camera attention panel | [`frontend/src/cameraAttention.jsx`](../frontend/src/cameraAttention.jsx) |
| API proxy for development | [`frontend/vite.config.js`](../frontend/vite.config.js) |
| Frontend tests | [`frontend/test/`](../frontend/test/) |

The authenticated application includes dashboard, resumes, interview preparation, history, performance, roadmap, settings, active interview, and report pages. Public routes include landing/features/about/contact, privacy/terms, sign-in, and registration pages. The `/upload` path redirects to resume management.

## API connection

The app sends requests to a same-origin `/api` base URL and includes credentials. Mutating requests obtain and send the CSRF token in `X-CSRF-Token`. It handles expired authentication by clearing the signed-in user state and returning to the appropriate auth flow.

- **Vite development server:** `/api/*` is rewritten without the `/api` prefix and proxied to `VITE_API_PROXY_TARGET`, defaulting to `http://127.0.0.1:8010`.
- **Docker Compose:** the frontend is served by Nginx on port `5173`; `/api` requests are proxied to the `backend` service by [`frontend/nginx.conf`](../frontend/nginx.conf). `VITE_API_PROXY_TARGET` is only used by Vite’s development proxy.

The frontend expects the API contract documented in [`BACKEND.md`](BACKEND.md). It does not contain Gemini credentials.

## Interview behavior and privacy

- Voice answers use the browser’s speech-recognition API where available. The transcript is submitted for backend evaluation but is not displayed in the answer text field for voice input. Browser speech recognition may use Chrome’s speech service.
- Pause count, total/longest pause, and speaking duration are approximate browser-derived metrics. Only the metrics and answer transcript are sent; raw audio is not recorded or uploaded.
- Camera attention checks use MediaPipe in the browser to estimate face/head direction. Frames are processed locally and are not sent to the backend or Gemini.
- If an active monitored interview tab becomes hidden, the frontend requests cancellation. Three distinct attention-warning events also cancel the interview. Browser focus cues are estimates and can produce false warnings.
- The dashboard score-trend chart uses available completed report scores and displays an empty state when no scores exist; it does not fabricate sample history.

These features depend on browser support, camera/microphone permissions, and—in some cases—network access to browser or model resources. Test them in the target Chrome version and deployment environment.

## Run locally

Start the backend and its dependencies as described in [`BACKEND.md`](BACKEND.md). Then, in another PowerShell terminal:

```powershell
Set-Location frontend
npm ci
npm run dev
```

Vite prints the local development URL, usually <http://localhost:5173>. The API proxy defaults to the host backend at `http://127.0.0.1:8010`. To target another backend, set `VITE_API_PROXY_TARGET` before starting Vite.

For the full Docker-based application, use the [root README quick start](../README.md#quick-start).

## Tests and production build

From the repository root:

```powershell
npm --prefix frontend ci
npm --prefix frontend test
npm --prefix frontend run build
```

The test script runs Node’s interview-navigation tests and Vitest component/helper tests. The production assets are emitted to `frontend/dist/`; Compose’s frontend image serves the production build.

For visible verification, open the app in Chrome, register or sign in, and exercise a resume workflow. Test voice and camera separately with permissions enabled; verify that tab hiding and repeated distinct camera warnings cancel the active interview. Automated DOM tests and a successful production build do not test physical devices or browser permissions.
