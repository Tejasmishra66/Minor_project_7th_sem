// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/main.jsx";

vi.mock("../src/speechMetrics.js", () => ({
  startSpeechMetricsCapture: vi.fn(async () => ({
    stop: async () => ({
      pause_count: 2,
      total_pause_seconds: 3.2,
      longest_pause_seconds: 2.1,
      speaking_duration_seconds: 14.6,
    }),
  })),
}));

const currentUser = { id: 42, full_name: "Alex Morgan", email: "alex@example.test" };
const emptyDashboard = {
  user: currentUser,
  summary: { resume_count: 0, interview_count: 0, completed_interview_count: 0, average_score: null },
  recent_interviews: [],
};
const resume = {
  candidate_id: 11,
  filename: "alex-resume.docx",
  name: "Alex Morgan",
  email: null,
  phone: null,
  skills: ["Python", "React"],
  experience_years: 2,
  experience: ["Research internship at a fictional lab"],
  education: ["Bachelor of Computer Science"],
  projects: ["Student Planner built with Python and React"],
  domain_tags: ["web development"],
  extracted: {
    candidate_name: "Alex Morgan", skills: ["Python", "React"], experience_years: 2,
    experience: ["Research internship at a fictional lab"], education: ["Bachelor of Computer Science"],
    projects: ["Student Planner built with Python and React"], domain_tags: ["web development"],
  },
  edited_fields: [],
};

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe("authenticated product screens", () => {
  let signedIn;
  let fetchMock;
  let dashboardData;

  beforeEach(() => {
    signedIn = false;
    dashboardData = emptyDashboard;
    window.history.replaceState({}, "", "/login");
    fetchMock = vi.fn(async (input, options = {}) => {
      const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api/, "");
      const method = (options.method || "GET").toUpperCase();
      if (path === "/auth/csrf") return jsonResponse({ csrf_token: "synthetic-csrf-token" });
      if (path === "/auth/me") return signedIn ? jsonResponse(currentUser) : jsonResponse({ detail: "Sign in to continue." }, 401);
      if (path === "/auth/login" && method === "POST") {
        const body = JSON.parse(options.body);
        if (body.password === "wrong-password") return jsonResponse({ detail: "Email or password is incorrect." }, 401);
        signedIn = true;
        return jsonResponse({ user: currentUser, csrf_token: "signed-in-csrf" });
      }
      if (path === "/auth/register" && method === "POST") {
        signedIn = true;
        return jsonResponse({ user: currentUser, csrf_token: "registered-csrf" });
      }
      if (path === "/auth/logout" && method === "POST") { signedIn = false; return jsonResponse({ status: "ok" }); }
      if (path === "/dashboard") return jsonResponse(dashboardData);
      if (path === "/resumes") return jsonResponse({ items: [resume], total: 1 });
      if (path === "/resumes/11" && method === "PUT") {
        const body = JSON.parse(options.body);
        return jsonResponse({ ...resume, ...body, extracted: resume.extracted, edited_fields: ["skills"] });
      }
      if (path === "/interviews") return jsonResponse({ items: [{
        session_id: 73, candidate_id: 11, profile_name: "Alex Morgan", resume_name: "alex-resume.docx",
        job_role: "Python Developer", status: "completed", started_at: "2026-02-01T10:00:00Z",
        ended_at: "2026-02-01T11:00:00Z", report_available: true, overall_score: 8.1, question_count: 5,
      }], total: 1, page: 1, page_size: 10 });
      if (path === "/interview/73/report") return jsonResponse({
        id: 90, session_id: 73, overall_score: 8.1, generated_at: "2026-02-01T11:00:00Z",
        summary: { primary_answered_count: 5, primary_question_count: 5, semantic_evaluation_count: 5,
          evaluation_unavailable_count: 0, overall_score: 8.1, dimension_scores: null, question_results: [], follow_up_results: [] },
      });
      if (path === "/interview/73") return jsonResponse({ session_id: 73, candidate_id: 11, status: "completed", questions: [], profile: { skills: ["Python"], projects: [] } });
      return jsonResponse({ detail: `Unhandled test request ${method} ${path}` }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("shows the public landing page at the root for a signed-out visitor", async () => {
    window.history.replaceState({}, "", "/");
    render(<App />);
    expect(await screen.findByRole("heading", { name: /Prepare smarter/i })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Public navigation" })).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Sign in" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "Get started" }).length).toBeGreaterThan(0);
    expect(screen.getByText("Camera attention cues are approximate and informational. They are not eye tracking, identity recognition, or a measure of answer quality.")).toBeTruthy();
  });

  it.each([
    ["/features", /Practice built around your experience/],
    ["/about", /Practice should help you understand your own story/],
    ["/contact", /We welcome thoughtful feedback/],
    ["/privacy", /Privacy policy/],
    ["/terms", /Terms of service/],
  ])("keeps public information route %s available without authentication", async (path, heading) => {
    window.history.replaceState({}, "", path);
    render(<App />);
    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
  });

  it("restores auth state and redirects protected pages to login", async () => {
    window.history.replaceState({}, "", "/history");
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeTruthy();
  });

  it("logs in, sends the CSRF header, and renders the real dashboard empty state", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "Welcome back" });
    await user.type(screen.getByLabelText("Email address"), "alex@example.test");
    await user.type(screen.getByLabelText("Password"), "a-long-synthetic-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Workspace overview" })).toBeTruthy();
    expect(screen.getByText("No sessions recorded")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Next steps" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Add a resume profile/ })).toBeTruthy();
    expect(screen.getByText("Your score history will appear here")).toBeTruthy();
    const loginCall = fetchMock.mock.calls.find(([input, options]) => String(input).includes("/auth/login") && options?.method === "POST");
    expect(loginCall?.[1]?.headers.get("X-CSRF-Token")).toBe("synthetic-csrf-token");
    expect(loginCall?.[1]?.credentials).toBe("include");
  });

  it("plots recent completed interview scores and excludes sessions without reports", async () => {
    signedIn = true;
    dashboardData = {
      user: currentUser,
      summary: { resume_count: 1, interview_count: 3, completed_interview_count: 2, average_score: 7.5 },
      recent_interviews: [
        { session_id: 73, status: "completed", report_available: true, overall_score: 8.5, started_at: "2026-03-03T10:00:00Z" },
        { session_id: 72, status: "cancelled", report_available: false, overall_score: null, started_at: "2026-03-02T10:00:00Z" },
        { session_id: 71, status: "completed", report_available: true, overall_score: 6.5, started_at: "2026-03-01T10:00:00Z" },
      ],
    };
    window.history.replaceState({}, "", "/");
    const { container } = render(<App />);
    const chart = await screen.findByRole("img", { name: /Scores for 2 recent completed interviews/ });
    expect(chart).toBeTruthy();
    expect(container.querySelectorAll(".dashboard-chart-point")).toHaveLength(2);
    expect(container.querySelectorAll(".dashboard-chart-line")).toHaveLength(1);
    expect([...container.querySelectorAll(".dashboard-chart-score")].map((label) => label.textContent)).toEqual(["6.5", "8.5"]);
    expect(screen.getByText("2 reports")).toBeTruthy();
  });

  it("reinitializes CSRF after logout before a second login", async () => {
    const user = userEvent.setup();
    signedIn = true;
    window.history.replaceState({}, "", "/");
    const initialApp = render(<App />);
    await screen.findByRole("heading", { name: "Workspace overview" });
    await user.click(screen.getByText("Alex Morgan", { selector: ".account-name" }));
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("heading", { name: /Prepare smarter/i });
    initialApp.unmount();
    render(<React.StrictMode><App /></React.StrictMode>);
    await screen.findByRole("heading", { name: /Prepare smarter/i });
    await user.click(screen.getAllByRole("link", { name: "Sign in" })[0]);
    await screen.findByRole("heading", { name: "Welcome back" });
    await user.type(screen.getByLabelText("Email address"), "alex@example.test");
    await user.type(screen.getByLabelText("Password"), "a-long-synthetic-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Workspace overview" })).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/auth/csrf"))).toHaveLength(2);
  });

  it("creates a new account only after CSRF initialization and preserves credentials", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/register");
    render(<App />);
    await screen.findByRole("heading", { name: "Create your account" });
    await user.type(screen.getByLabelText("Full name"), "Taylor Candidate");
    await user.type(screen.getByLabelText("Email address"), "taylor@example.test");
    await user.type(screen.getByLabelText("Password"), "a-long-synthetic-password");
    await user.type(screen.getByLabelText("Confirm password"), "a-long-synthetic-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("heading", { name: "Workspace overview" })).toBeTruthy();
    const csrfCallIndex = fetchMock.mock.calls.findIndex(([input]) => String(input).includes("/auth/csrf"));
    const registerCallIndex = fetchMock.mock.calls.findIndex(([input, options]) => String(input).includes("/auth/register") && options?.method === "POST");
    const registerCall = fetchMock.mock.calls[registerCallIndex];
    expect(csrfCallIndex).toBeGreaterThanOrEqual(0);
    expect(registerCallIndex).toBeGreaterThan(csrfCallIndex);
    expect(registerCall[1].headers.get("X-CSRF-Token")).toBe("synthetic-csrf-token");
    expect(registerCall[1].credentials).toBe("include");
  });

  it("refreshes and retries once when the backend rejects a stale CSRF token", async () => {
    const user = userEvent.setup();
    const originalFetch = fetchMock.getMockImplementation();
    let tokenNumber = 0;
    let rejectFirstLogin = true;
    fetchMock.mockImplementation(async (input, options = {}) => {
      const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api/, "");
      if (path === "/auth/csrf") return jsonResponse({ csrf_token: `fresh-test-token-${++tokenNumber}` });
      if (path === "/auth/login" && rejectFirstLogin) {
        rejectFirstLogin = false;
        return jsonResponse({ detail: "CSRF token is missing or invalid. Refresh and try again." }, 403);
      }
      return originalFetch(input, options);
    });
    window.history.replaceState({}, "", "/login");
    render(<App />);
    await screen.findByRole("heading", { name: "Welcome back" });
    await user.type(screen.getByLabelText("Email address"), "alex@example.test");
    await user.type(screen.getByLabelText("Password"), "a-long-synthetic-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Workspace overview" })).toBeTruthy();
    const loginCalls = fetchMock.mock.calls.filter(([input, options]) => String(input).includes("/auth/login") && options?.method === "POST");
    expect(loginCalls).toHaveLength(2);
    expect(loginCalls[0][1].headers.get("X-CSRF-Token")).toBe("fresh-test-token-1");
    expect(loginCalls[1][1].headers.get("X-CSRF-Token")).toBe("fresh-test-token-2");
  });

  it("validates registration fields before sending account data", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/register");
    render(<App />);
    await screen.findByRole("heading", { name: "Create your account" });
    await user.type(screen.getByLabelText("Email address"), "alex@example.test");
    await user.type(screen.getByLabelText("Full name"), "Alex Morgan");
    await user.type(screen.getByLabelText("Password"), "short");
    await user.type(screen.getByLabelText("Confirm password"), "short");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect((await screen.findByRole("alert")).textContent).toContain("at least 12 characters");
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/auth/register"))).toBe(false);
  });

  it("loads and saves a candidate-corrected resume profile", async () => {
    const user = userEvent.setup();
    signedIn = true;
    window.history.replaceState({}, "", "/resumes");
    render(<App />);
    await screen.findByRole("heading", { name: "My resumes" });
    const skills = await screen.findByLabelText(/Skills/);
    await user.clear(skills);
    await user.type(skills, "Python\nReact\nPostgreSQL");
    await user.click(screen.getByRole("button", { name: "Save profile changes" }));
    expect((await screen.findByRole("status")).textContent).toContain("Profile saved");
    expect(screen.getByText("Corrected", { selector: "span" })).toBeTruthy();
  });

  it("navigates from interview history to the saved report", async () => {
    const user = userEvent.setup();
    signedIn = true;
    fetchMock.mockImplementation(async (input, options = {}) => {
      const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api/, "");
      const method = (options.method || "GET").toUpperCase();
      if (path === "/auth/csrf") return jsonResponse({ csrf_token: "report-csrf" });
      if (path === "/auth/me") return jsonResponse(currentUser);
      if (path === "/interviews") return jsonResponse({ items: [{
        session_id: 73, candidate_id: 11, profile_name: "Alex Morgan", resume_name: "alex-resume.docx",
        job_role: "Python Developer", status: "completed", started_at: "2026-02-01T10:00:00Z",
        ended_at: "2026-02-01T11:00:00Z", report_available: true, overall_score: 8.1, question_count: 2,
      }], total: 1, page: 1, page_size: 10 });
      if (path === "/interview/73/report") return jsonResponse({
        id: 90, session_id: 73, overall_score: 8.1, generated_at: "2026-02-01T11:00:00Z",
        summary: { primary_answered_count: 2, primary_question_count: 2, semantic_evaluation_count: 1,
          evaluation_unavailable_count: 1, overall_score: 8.1,
          dimension_scores: { technical_correctness: 8, relevance: 7 },
          question_results: [
            { question_id: 501, category: "Technical", difficulty: "medium", evaluation_status: "completed", supporting_facts: [],
              evaluation: { overall_score: 8, summary: "Clear explanation.", technical_correctness: 8, conceptual_understanding: 7, relevance: 8, completeness: 7, practical_application: 8, communication_clarity: 8, strengths: [], missing_concepts: [], technical_inaccuracies: [], improvement_suggestions: [], stronger_answer_example: "" } },
            { question_id: 502, category: "Project", difficulty: "medium", evaluation_status: "unavailable", supporting_facts: [], evaluation: null },
          ], follow_up_results: [] },
      });
      if (path === "/interview/73") return jsonResponse({
        session_id: 73, candidate_id: 11, status: "completed", questions: [{
          id: 501, question: "Describe your approach to the project?", answers: [{
            id: 601, answer: null, voice_input: true, speech_metrics: {
              pause_count: 2, total_pause_seconds: 3.2, longest_pause_seconds: 2.1, speaking_duration_seconds: 14.6,
            },
          }],
        }],
      });
      return jsonResponse({}, 404);
    });
    window.history.replaceState({}, "", "/history");
    render(<App />);
    await screen.findByRole("heading", { name: "Interview history" });
    await user.click(await screen.findByRole("link", { name: /Report/ }));
    expect(await screen.findByRole("heading", { name: "Interview performance report" })).toBeTruthy();
    expect(await screen.findByText("Overall semantic score: 8.1/10")).toBeTruthy();
    expect(await screen.findByText("Showing 2 of 2 primary questions")).toBeTruthy();
    expect(screen.getByText("Describe your approach to the project?")).toBeTruthy();
    await user.click(screen.getByText("Describe your approach to the project?"));
    expect(await screen.findByRole("region", { name: "Descriptive speech metrics" })).toBeTruthy();
    expect(screen.getByText("Measured locally from microphone activity. These observations are not a confidence score or an assessment of answer quality.")).toBeTruthy();
    await user.selectOptions(screen.getByRole("combobox", { name: "Filter question feedback" }), "scored");
    expect(await screen.findByText("Showing 1 of 2 primary questions")).toBeTruthy();
    expect(screen.queryByText("Question 502")).toBeNull();
    await user.click(screen.getByRole("button", { name: /technical correctness 8\/10/i }));
    expect(screen.getByRole("button", { name: /technical correctness 8\/10/i }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows a cancelled interview as closed without exposing answer controls", async () => {
    signedIn = true;
    fetchMock.mockImplementation(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api/, "");
      if (path === "/auth/csrf") return jsonResponse({ csrf_token: "cancel-csrf" });
      if (path === "/auth/me") return jsonResponse(currentUser);
      if (path === "/interview/73") return jsonResponse({ session_id: 73, candidate_id: 11, status: "cancelled", questions: [] });
      return jsonResponse({}, 404);
    });
    window.history.replaceState({}, "", "/interview/73?mode=camera");
    render(<App />);
    expect(await screen.findByRole("heading", { name: "This interview was cancelled" })).toBeTruthy();
    expect(screen.getByText(/session is closed and cannot accept more answers/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Return to interview history" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Your answer" })).toBeNull();
  });

  it.each([
    { mode: "voice", count: 5 },
    { mode: "voice", count: 7 },
    { mode: "camera", count: 5 },
    { mode: "camera", count: 7 },
  ])("generates $count questions in $mode mode without changing the shared API payload and preserves the mode", async ({ mode, count }) => {
    signedIn = true;
    const sessionId = 817;
    let generationBody;
    fetchMock.mockImplementation(async (input, options = {}) => {
      const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api/, "");
      const method = (options.method || "GET").toUpperCase();
      if (path === "/auth/csrf") return jsonResponse({ csrf_token: "prepare-csrf" });
      if (path === "/auth/me") return jsonResponse(currentUser);
      if (path === "/resumes") return jsonResponse({ items: [resume], total: 1 });
      if (path === "/resumes/11/sessions" && method === "POST") return jsonResponse({ session_id: sessionId });
      if (path === "/interview/generate" && method === "POST") {
        generationBody = JSON.parse(options.body);
        return jsonResponse({ session_id: sessionId, generator: "gemini", questions: Array.from({ length: count }, (_, index) => ({
          id: 900 + index, question: `Synthetic question ${index + 1}`, category: "Technical", difficulty: "medium",
          expected_concepts: ["Python"], skill_tags: ["Python"], supporting_facts: [], answers: [], follow_ups: [],
        })) });
      }
      if (path === `/interview/${sessionId}`) return jsonResponse({
        session_id: sessionId, candidate_id: 11, status: "active", profile: { skills: ["Python"], projects: [] },
        questions: Array.from({ length: count }, (_, index) => ({
          id: 900 + index, question: `Synthetic question ${index + 1}`, category: "Technical", difficulty: "medium",
          expected_concepts: ["Python"], skill_tags: ["Python"], supporting_facts: [], answers: [], follow_ups: [],
        })),
      });
      return jsonResponse({ detail: `Unhandled preparation request ${method} ${path}` }, 404);
    });
    window.history.replaceState({}, "", "/prepare?candidate_id=11");
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "Set up your practice" });
    if (mode === "camera") await user.click(screen.getByRole("radio", { name: /Live Camera Interview/ }));
    if (count === 7) await user.click(screen.getByRole("button", { name: "7 questions" }));
    await user.click(screen.getByRole("button", { name: `Generate ${count} interview questions` }));
    const startLink = await screen.findByRole("link", { name: /Start interview/ });
    expect(generationBody).toEqual({ candidate_id: 11, session_id: sessionId, count, job_role: null, job_description: null });
    expect(startLink.getAttribute("href")).toBe(`/interview/${sessionId}?mode=${mode}`);
    await user.click(startLink);
    await waitFor(() => expect(window.location.pathname).toBe(`/interview/${sessionId}`));
    expect(window.location.search).toBe(`?mode=${mode}`);
    if (mode === "camera") expect(await screen.findByRole("button", { name: "Enable camera & calibrate" })).toBeTruthy();
  });

  it("keeps spoken transcripts hidden, submits them with local pause metrics, and completes the report flow", async () => {
    signedIn = true;
    window.history.replaceState({}, "", "/interview/73");
    let answer = null;
    let followup = false;
    let completed = false;
    const question = { id: 501, question: "Describe a project where you used Python.", category: "Project", difficulty: "medium", skill_tags: ["Python"], supporting_facts: [], answers: [], follow_ups: [] };
    const followupQuestion = { id: 502, question: "How did you validate the result?", is_followup: true, answers: [], supporting_facts: [] };
    fetchMock.mockImplementation(async (input, options = {}) => {
      const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api/, "");
      const method = (options.method || "GET").toUpperCase();
      if (path === "/auth/csrf") return jsonResponse({ csrf_token: "voice-csrf" });
      if (path === "/auth/me") return jsonResponse(currentUser);
      if (path === "/interview/73" && method === "GET") return jsonResponse({
        session_id: 73, candidate_id: 11, status: completed ? "completed" : "active", job_role: "Python Developer",
        profile: { skills: ["Python"], projects: [] },
        questions: [{ ...question, answers: answer ? [{
          id: 601, answer: null, voice_input: true,
          speech_metrics: answer.speech_metrics,
          evaluation_status: "completed", evaluation: null,
        }] : [], follow_ups: followup ? [followupQuestion] : [] },
        ...(followup ? [{ ...followupQuestion, parent_question_id: 501 }] : [])],
      });
      if (path === "/interview/73/answers" && method === "POST") {
        answer = JSON.parse(options.body);
        followup = true;
        return jsonResponse({ id: 601, question_id: 501, evaluation_status: "in_progress", evaluation: null, message: "Answer saved; evaluation is continuing in the background." });
      }
      if (path === "/interview/73/complete" && method === "POST") { completed = true; return jsonResponse({ session_id: 73 }); }
      if (path === "/interview/73/report") return jsonResponse({ id: 90, session_id: 73, overall_score: 7.5, summary: { primary_answered_count: 1, primary_question_count: 1, semantic_evaluation_count: 1, evaluation_unavailable_count: 0, overall_score: 7.5, dimension_scores: null, question_results: [], follow_up_results: [] } });
      return jsonResponse({ detail: `Unhandled voice test request ${method} ${path}` }, 404);
    });

    const recognitionInstances = [];
    class MockRecognition {
      start() { this.onstart?.(); }
      stop() { this.onend?.(); }
      constructor() { recognitionInstances.push(this); }
    }
    const spoken = [];
    const speechQueue = [];
    const speechCancel = vi.fn(() => {
      const cancelled = speechQueue.splice(0);
      cancelled.forEach((utterance) => utterance.onerror?.({ error: "canceled" }));
    });
    class MockUtterance { constructor(text) { this.text = text; } }
    vi.stubGlobal("SpeechRecognition", MockRecognition);
    vi.stubGlobal("SpeechSynthesisUtterance", MockUtterance);
    vi.stubGlobal("speechSynthesis", { cancel: speechCancel, speak: (utterance) => { spoken.push(utterance.text); speechQueue.push(utterance); utterance.onstart?.(); } });

    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole("heading", { name: question.question })).toBeTruthy();
    await waitFor(() => expect(spoken.filter((text) => text === question.question)).toHaveLength(1));
    const initialUtterance = speechQueue[0];
    await user.click(screen.getByRole("button", { name: "Stop speech" }));
    expect(speechCancel).toHaveBeenCalled();
    expect(speechQueue).toHaveLength(0);
    expect(screen.getByText("Speak your answer without displaying the transcript, or type it below.")).toBeTruthy();
    // The question's effect is keyed by question ID: stopping it does not schedule a new utterance.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(spoken.filter((text) => text === question.question)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Replay question" }));
    expect(spoken.filter((text) => text === question.question)).toHaveLength(2);
    const replayUtterance = speechQueue[0];
    await user.click(screen.getByRole("button", { name: "Stop speech" }));
    expect(speechQueue).toHaveLength(0);
    initialUtterance.onend?.();
    expect(screen.getByText("Speak your answer without displaying the transcript, or type it below.")).toBeTruthy();
    replayUtterance.onend?.();

    await user.click(screen.getByRole("button", { name: "Start microphone" }));
    expect(await screen.findByText(/Listening\. Your transcript stays hidden/)).toBeTruthy();
    expect(recognitionInstances[0].lang).toBe(window.navigator.language || "en-US");
    act(() => recognitionInstances[0].onresult({ results: [[{ transcript: "I built a small project" }]] }));
    const transcript = screen.getByLabelText(/Your answer/);
    expect(transcript.value).toBe("");
    await user.click(screen.getByRole("button", { name: "Stop microphone" }));
    await screen.findByRole("button", { name: "Start microphone" });
    expect(screen.getByText(/Voice answer ready to submit · 5 words · transcript hidden/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Review & submit answer" }));
    expect(await screen.findByText("Submit captured voice answer? The transcript remains hidden.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Confirm & submit" }));
    expect(await screen.findByText(followupQuestion.question)).toBeTruthy();
    expect(screen.queryByText("Answer saved; evaluation is continuing in the background.")).toBeNull();
    await waitFor(() => expect(spoken).toContain(followupQuestion.question));
    expect(answer).toEqual({
      answer: "I built a small project",
      question_id: 501,
      voice_input: true,
      speech_metrics: {
        pause_count: 2,
        total_pause_seconds: 3.2,
        longest_pause_seconds: 2.1,
        speaking_duration_seconds: 14.6,
      },
    });
    await user.click(await screen.findByRole("button", { name: "Complete Interview & View Report" }));
    expect(await screen.findByRole("heading", { name: "Interview performance report" })).toBeTruthy();
    expect(await screen.findByText("Overall semantic score: 7.5/10")).toBeTruthy();
  });

  it("keeps typed answers available when speech is unsupported or microphone permission is denied", async () => {
    signedIn = true;
    window.history.replaceState({}, "", "/interview/73");
    fetchMock.mockImplementation(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api/, "");
      if (path === "/auth/csrf") return jsonResponse({ csrf_token: "voice-csrf" });
      if (path === "/auth/me") return jsonResponse(currentUser);
      if (path === "/interview/73") return jsonResponse({ session_id: 73, candidate_id: 11, status: "active", questions: [{ id: 501, question: "Describe a project where you used Python.", category: "Project", difficulty: "medium", answers: [], follow_ups: [] }] });
      return jsonResponse({}, 404);
    });
    vi.stubGlobal("SpeechRecognition", undefined);
    vi.stubGlobal("webkitSpeechRecognition", undefined);
    const user = userEvent.setup();
    render(<App />);
    const microphone = await screen.findByRole("button", { name: "Start microphone" });
    await user.click(microphone);
    expect((await screen.findByRole("alert")).textContent).toContain("not supported in this browser");
    expect(screen.getByLabelText(/Your answer/)).toBeTruthy();

    let deniedRecognition;
    class DeniedRecognition {
      constructor() { deniedRecognition = this; }
      start() { this.onstart?.(); }
      stop() { this.onend?.(); }
    }
    vi.stubGlobal("SpeechRecognition", DeniedRecognition);
    await user.click(screen.getByRole("button", { name: "Start microphone" }));
    await screen.findByText(/Listening\. Your transcript stays hidden/);
    deniedRecognition.onerror({ error: "not-allowed" });
    expect((await screen.findByRole("alert")).textContent).toContain("Microphone access was denied");
    expect(screen.getByLabelText(/Your answer/)).toBeTruthy();
  });

  it("shows sanitized API failures instead of blank dashboard content", async () => {
    signedIn = true;
    fetchMock.mockImplementation(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api/, "");
      if (path === "/auth/csrf") return jsonResponse({ csrf_token: "csrf" });
      if (path === "/auth/me") return jsonResponse(currentUser);
      if (path === "/dashboard") return jsonResponse({ detail: "Dashboard temporarily unavailable." }, 503);
      return jsonResponse({}, 404);
    });
    window.history.replaceState({}, "", "/");
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toContain("Dashboard temporarily unavailable.");
  });
});
