import React, { createContext, StrictMode, useContext, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { nextQuestionIndex, previousQuestionIndex } from "./interviewNavigation.js";
import { protectedRouteState, validateAuthForm } from "./authHelpers.js";
import { getSpeechRecognitionConstructor, speakText, stopSpeech } from "./browserSpeech.js";
import { startSpeechMetricsCapture } from "./speechMetrics.js";
import { CameraAttentionPanel } from "./cameraAttention.jsx";
import "./styles.css";

const API = "/api";
let csrfToken = "";
let csrfInitialization = null;
const AuthContext = createContext(null);

class ApiRequestError extends Error {
  constructor(message, status = null, networkErrorType = null) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.networkErrorType = networkErrorType;
  }
}

async function initializeCsrf(forceRefresh = false) {
  if (!forceRefresh && csrfToken) return csrfToken;
  if (csrfInitialization) return csrfInitialization;
  csrfInitialization = (async () => {
    let response;
    try {
      response = await fetch(`${API}/auth/csrf`, { credentials: "include" });
    } catch (networkError) {
      throw new ApiRequestError(
        "Could not reach the interview server. Check your connection and try again.",
        null,
        networkError?.name || "NetworkError",
      );
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiRequestError(body.detail || "Could not initialize secure requests.", response.status);
    if (typeof body.csrf_token !== "string" || !body.csrf_token) {
      throw new ApiRequestError("The server did not provide a security token. Refresh and try again.", response.status);
    }
    csrfToken = body.csrf_token;
    return csrfToken;
  })();
  try { return await csrfInitialization; }
  finally { csrfInitialization = null; }
}

async function requestJson(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const mutating = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
  const headers = new Headers(options.headers || {});
  if (mutating) {
    const authenticating = path === "/auth/login" || path === "/auth/register";
    await initializeCsrf(authenticating);
    headers.set("X-CSRF-Token", csrfToken);
  }
  const send = () => fetch(`${API}${path}`, { ...options, credentials: "include", headers: new Headers(headers) });
  let response;
  try {
    response = await send();
  } catch (networkError) {
    throw new ApiRequestError(
      "Could not reach the interview server. Check your connection and try again.",
      null,
      networkError?.name || "NetworkError",
    );
  }
  let body = await response.json().catch(() => ({}));
  if (mutating && response.status === 403 && body.detail === "CSRF token is missing or invalid. Refresh and try again.") {
    csrfToken = "";
    await initializeCsrf(true);
    headers.set("X-CSRF-Token", csrfToken);
    try { response = await send(); }
    catch (networkError) {
      throw new ApiRequestError(
        "Could not reach the interview server. Check your connection and try again.",
        null,
        networkError?.name || "NetworkError",
      );
    }
    body = await response.json().catch(() => ({}));
  }
  if (response.status === 401 && path !== "/auth/me" && path !== "/auth/login" && typeof window !== "undefined") {
    window.dispatchEvent(new Event("resume-auth-expired"));
  }
  if (!response.ok) {
    const detail = typeof body.detail === "string"
      ? body.detail
      : Array.isArray(body.detail)
        ? body.detail.map((item) => {
          if (!item || typeof item.msg !== "string") return "";
          const location = Array.isArray(item.loc) ? item.loc.slice(1).join(".") : "";
          return location ? `${location}: ${item.msg}` : item.msg;
        }).filter(Boolean).join(" ") || "The request could not be completed."
        : "The request could not be completed.";
    throw new ApiRequestError(detail, response.status);
  }
  if (typeof body.csrf_token === "string") csrfToken = body.csrf_token;
  return body;
}

function questionGenerationErrorMessage(error, stage) {
  if (stage === "session") {
    if (error.status === 401 || error.status === 403) return "Your sign-in session expired. Sign in again before preparing an interview.";
    if (error.status === 404) return "The selected resume could not be found. Reload your resume list and try again.";
    if (error.status === 422) return "This resume profile cannot start an interview yet. Review the profile and try again.";
    if (error.status === 409) return "An interview session could not be created for this resume. Refresh and try again.";
    if (error.status === 503) return "The interview service could not create a session right now. Please retry.";
  }
  if (error.status === 401 || error.status === 403) return "Your sign-in session expired or is no longer authorized. Sign in and try again.";
  if (error.status === 404) return "The selected resume or interview session could not be found. Select the resume again and retry.";
  if (error.status === 409) return "Questions already exist for this interview session. Start a new interview session to generate another set.";
  if (error.status === 422) return "The resume profile or question setup needs attention. Review the selected resume and try again.";
  if (error.status === 429) return "Gemini rate limit or quota was reached. Wait a moment before trying again.";
  if (error.status === 502) return "The AI response did not pass question validation. Please retry generation.";
  if (error.status === 503) return "The AI question provider is temporarily unavailable. Please retry in a moment.";
  if (error.status === 504) return "The AI question provider timed out. Please retry generation.";
  if (error.status >= 500) return "The interview server could not complete question generation. Please retry.";
  return error.message || "Question generation could not be completed. Please retry.";
}

function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState("loading");
  useEffect(() => {
    let active = true;
    const expire = () => { if (active) { setUser(null); setStatus("ready"); } };
    window.addEventListener("resume-auth-expired", expire);
    initializeCsrf()
      .then(() => requestJson("/auth/me"))
      .then((current) => { if (active) { setUser(current); setStatus("ready"); } })
      .catch(() => { if (active) { setUser(null); setStatus("ready"); } });
    return () => { active = false; window.removeEventListener("resume-auth-expired", expire); };
  }, []);

  async function signIn(email, password) {
    const result = await requestJson("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
    setUser(result.user);
    return result.user;
  }

  async function signUp(fullName, email, password) {
    const result = await requestJson("/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ full_name: fullName, email, password }) });
    setUser(result.user);
    return result.user;
  }

  async function signOut() {
    await requestJson("/auth/logout", { method: "POST" });
    csrfToken = "";
    setUser(null);
  }

  async function saveAccount(fullName) {
    const result = await requestJson("/auth/me", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ full_name: fullName }) });
    setUser(result);
    return result;
  }

  return <AuthContext.Provider value={{ user, status, signIn, signUp, signOut, saveAccount }}>{children}</AuthContext.Provider>;
}

function useAuth() { return useContext(AuthContext); }

function Page({ title, eyebrow, description, actions, children, className = "" }) {
  return <section className={`page-content ${className}`.trim()}>
    <div className="page-heading">
      <div>{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1>{description && <p className="page-description">{description}</p>}</div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
    {children}
  </section>;
}

function AuthPage({ mode }) {
  const registering = mode === "register";
  const { user, status, signIn, signUp } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [form, setForm] = useState({ fullName: "", email: "", password: "", confirmation: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  if (status === "loading") return <main className="auth-screen"><div className="loading-card"><span className="spinner" />Restoring your secure session…</div></main>;
  if (user) return <Navigate to="/" replace />;
  async function submit(event) {
    event.preventDefault();
    const validation = validateAuthForm({ ...form, mode });
    if (validation) return setError(validation);
    setBusy(true);
    setError("");
    try {
      if (registering) await signUp(form.fullName, form.email, form.password);
      else await signIn(form.email, form.password);
      navigate(location.state?.from || "/", { replace: true });
    } catch (submitError) { setError(submitError.message); }
    finally { setBusy(false); }
  }
  return <main className="auth-screen">
    <PublicHeader compact />
    <div className="auth-layout">
      <section className="auth-story"><p className="eyebrow">A MORE THOUGHTFUL WAY TO PRACTICE</p><h2>Turn your experience into a clearer interview story.</h2><p>PracticeRoom builds questions from your resume, then gives you structured feedback to help you prepare with intention.</p><div className="auth-story-note"><span className="privacy-dot" /> Your resume and interview history stay in your account workspace.</div></section>
      <section className="auth-card">
      <p className="eyebrow">{registering ? "CREATE YOUR WORKSPACE" : "CANDIDATE WORKSPACE"}</p>
      <h1>{registering ? "Create your account" : "Welcome back"}</h1>
      <p className="muted">{registering ? "Start building a more focused interview practice." : "Sign in to continue your interview preparation."}</p>
      {error && <p className="error-banner" role="alert">{error}</p>}
      <form className="auth-form" onSubmit={submit}>
        {registering && <div className="auth-field"><label htmlFor="auth-full-name">Full name</label><input id="auth-full-name" autoComplete="name" value={form.fullName} maxLength={120} onChange={(event) => setForm({ ...form, fullName: event.target.value })} /></div>}
        <div className="auth-field"><label htmlFor="auth-email">Email address</label><input id="auth-email" type="email" autoComplete="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></div>
        <div className="auth-field"><label htmlFor="auth-password">Password</label><div className="password-input-wrap"><input id="auth-password" type={passwordVisible ? "text" : "password"} autoComplete={registering ? "new-password" : "current-password"} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} /><button className="password-toggle" type="button" aria-label={passwordVisible ? "Hide password" : "Show password"} aria-pressed={passwordVisible} onClick={() => setPasswordVisible((value) => !value)}>{passwordVisible ? "Hide" : "Show"}</button></div></div>
        {registering && <div className="auth-field"><label htmlFor="auth-confirmation">Confirm password</label><div className="password-input-wrap"><input id="auth-confirmation" type={passwordVisible ? "text" : "password"} autoComplete="new-password" value={form.confirmation} onChange={(event) => setForm({ ...form, confirmation: event.target.value })} /><button className="password-toggle" type="button" aria-label={passwordVisible ? "Hide password" : "Show password"} aria-pressed={passwordVisible} onClick={() => setPasswordVisible((value) => !value)}>{passwordVisible ? "Hide" : "Show"}</button></div></div>}
        {registering && <small className="muted">Use at least 12 characters. Your password is protected with Argon2 hashing.</small>}
        <button className="primary-button full-width" type="submit" disabled={busy}>{busy ? "Please wait…" : registering ? "Create account" : "Sign in"}</button>
      </form>
      <p className="auth-switch">{registering ? "Already have an account?" : "New to PracticeRoom?"} <Link to={registering ? "/login" : "/register"}>{registering ? "Sign in" : "Create an account"}</Link></p>
      <p className="auth-privacy">Your account protects your resume and interview history.</p>
    </section>
    </div>
    <PublicFooter compact />
  </main>;
}

function PublicHeader({ compact = false }) {
  const [menuOpen, setMenuOpen] = useState(false);
  return <header className={`public-header ${compact ? "public-header-compact" : ""}`}>
    <Link to="/" className="brand-lockup" aria-label="PracticeRoom home" onClick={() => setMenuOpen(false)}><span className="brand-mark"><span>p</span></span><span>Practice<span className="brand-light">Room</span></span></Link>
    {!compact && <button type="button" className="public-menu-toggle" aria-label={menuOpen ? "Close menu" : "Open menu"} aria-expanded={menuOpen} onClick={() => setMenuOpen((value) => !value)}><NavIcon name={menuOpen ? "close" : "menu"} /></button>}
    {!compact && <nav className={`public-nav ${menuOpen ? "public-nav-open" : ""}`} aria-label="Public navigation">
      <Link to="/" onClick={() => setMenuOpen(false)}>Home</Link>
      <Link to="/#features" onClick={() => setMenuOpen(false)}>Features</Link>
      <Link to="/#how-it-works" onClick={() => setMenuOpen(false)}>How it works</Link>
      <Link to="/about" onClick={() => setMenuOpen(false)}>About</Link>
      <Link to="/contact" onClick={() => setMenuOpen(false)}>Contact</Link>
      <span className="public-nav-actions"><Link className="public-sign-in" to="/login" onClick={() => setMenuOpen(false)}>Sign in</Link><Link className="primary-button" to="/register" onClick={() => setMenuOpen(false)}>Get started <NavIcon name="arrow" /></Link></span>
    </nav>}
  </header>;
}

function PublicFooter({ compact = false }) {
  return <footer className={`public-footer ${compact ? "public-footer-compact" : ""}`}>
    <div className="public-footer-main"><div className="public-footer-brand"><Link to="/" className="brand-lockup"><span className="brand-mark"><span>p</span></span><span>Practice<span className="brand-light">Room</span></span></Link><p>Resume-grounded interview practice, built to help you prepare with purpose.</p></div>
      {!compact && <div className="public-footer-links"><div><strong>Explore</strong><Link to="/#features">Features</Link><Link to="/#how-it-works">How it works</Link><Link to="/about">About</Link><Link to="/contact">Contact</Link></div><div><strong>Resources</strong><Link to="/privacy">Privacy policy</Link><Link to="/terms">Terms of service</Link><Link to="/login">Sign in</Link></div></div>}
    </div>
    <div className="public-footer-bottom"><span>© {new Date().getFullYear()} PracticeRoom</span><span>Practice guidance, not a hiring decision.</span>{!compact && <span className="footer-draft-note">Privacy and terms are draft product copy, not legal advice.</span>}</div>
  </footer>;
}

function PublicPageFrame({ children }) {
  return <div className="public-site"><PublicHeader /><main>{children}</main><PublicFooter /></div>;
}

const PUBLIC_FEATURES = [
  { icon: "file", title: "Resume intelligence", text: "Upload a resume, review extracted skills and experience, and ground interview questions in your projects." },
  { icon: "spark", title: "Personalized practice", text: "Generate technical questions from your resume, with optional role and job-description context and a focused interview length." },
  { icon: "mic", title: "Live voice interviews", text: "Hear questions aloud, answer through your microphone, and review or edit the speech transcript before submission." },
  { icon: "camera", title: "Optional camera mode", text: "Use local, approximate attention cues. The third distinct warning cancels the session; cues may be inaccurate and camera use is optional." },
  { icon: "layers", title: "Adaptive follow-ups", text: "When an answer warrants it, receive a follow-up that asks you to clarify or explore the topic further." },
  { icon: "chart", title: "Structured feedback", text: "Review semantic feedback across correctness, understanding, relevance, completeness, application, and written clarity." },
  { icon: "report", title: "Saved reports", text: "Revisit interview history, per-answer feedback, strengths, missing concepts, and improvement suggestions." },
];

function ProductPreview() {
  return <div className="product-preview" aria-label="Illustrative PracticeRoom interview screen">
    <div className="preview-window-bar"><span className="preview-dots"><i /><i /><i /></span><span>PracticeRoom <b>· Interview preview</b></span><span className="preview-window-status"><i /> LOCAL SESSION</span></div>
    <div className="preview-content"><div className="preview-sidebar"><span className="preview-mini-mark">p</span><i /><i /><i /><i /></div>
      <div className="preview-main"><div className="preview-topline"><span>PERSONALIZED PRACTICE</span><span className="preview-step">QUESTION 02 / 05</span></div><div className="preview-layout"><div className="preview-question"><div className="preview-ai-label"><span className="preview-ai-icon">✦</span> INTERVIEWER QUESTION</div><h3>How would you approach improving the reliability of a service?</h3><p>Grounded in your resume skills and selected interview context.</p><div className="preview-playback"><button type="button" tabIndex={-1} aria-hidden="true">▶</button><span>Question playback</span><div className="preview-wave">{Array.from({ length: 20 }, (_, index) => <i key={index} />)}</div></div><div className="preview-answer"><span>Your answer</span><div className="preview-answer-lines"><i /><i /><i /></div><small>Transcript stays editable before submission</small></div></div><div className="preview-camera"><div className="preview-camera-screen"><span className="preview-camera-caption">OPTIONAL CAMERA MODE</span><div className="preview-person"><span /><i /></div><span className="preview-attention"><i /> Attention OK</span></div><small>Approximate local attention cue</small></div></div>
        <div className="preview-footer"><span><i /> Resume grounded</span><span>AI feedback follows submission</span></div>
      </div>
    </div>
  </div>;
}

function LandingPage() {
  const { user, status } = useAuth();
  const location = useLocation();
  useEffect(() => {
    if (location.hash) window.setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: "smooth" }), 0);
  }, [location.hash]);
  return <PublicPageFrame>
    <section className="hero-section"><div className="hero-grid"><div className="hero-copy"><span className="hero-kicker"><i /> PERSONALIZED INTERVIEW PRACTICE</span><h1>Prepare smarter.<br /><span>Interview better.</span><br />Grow faster.</h1><p>PracticeRoom creates resume-grounded mock interviews, adapts follow-up questions to your answers, and gives you structured feedback on your technical strengths and skill gaps.</p><div className="hero-actions">{user ? <Link className="primary-button" to="/">Continue to dashboard <NavIcon name="arrow" /></Link> : <Link className="primary-button" to={status === "loading" ? "/login" : "/register"}>Get started <NavIcon name="arrow" /></Link>}<Link className="secondary-button" to="/#features">Explore features <NavIcon name="arrow" /></Link></div><div className="hero-assurance"><span><i /> Resume-grounded questions</span><span><i /> Voice first, camera optional</span></div></div><div className="hero-visual"><span className="preview-float-card"><span className="float-card-mark">✦</span><span><strong>Built around your experience</strong><small>Questions use your resume context</small></span></span><ProductPreview /><span className="hero-visual-caption">An interview workspace designed for focused practice</span></div></div><a className="hero-scroll-cue" href="#features">Explore the platform <span>↓</span></a></section>
    <section id="features" className="public-section features-section"><div className="section-intro"><p className="eyebrow">PRACTICE THAT FEELS PERSONAL</p><h2>Everything you need to prepare with intention.</h2><p>One connected workspace for your resume, live interview practice, and clear next-step feedback.</p></div><div className="feature-grid">{PUBLIC_FEATURES.map((feature, index) => <article className="feature-card" key={feature.title}><span className="feature-icon"><NavIcon name={feature.icon} /></span><span className="feature-index">0{index + 1}</span><h3>{feature.title}</h3><p>{feature.text}</p></article>)}</div><p className="feature-footnote">Camera attention cues are approximate and informational. They are not eye tracking, identity recognition, or a measure of answer quality.</p></section>
    <section id="how-it-works" className="public-section workflow-section"><div className="section-intro"><p className="eyebrow">A CLEAR PATH FROM RESUME TO REPORT</p><h2>Prepare in six simple steps.</h2><p>Each step builds on the work you have already done.</p></div><ol className="workflow-list">{[["01", "Create your account", "Open your private PracticeRoom workspace."], ["02", "Add a resume", "Review extracted skills, projects, and experience."], ["03", "Configure practice", "Choose a role context, length, and voice or camera mode."], ["04", "Answer questions", "Speak or type, then edit your transcript before submitting."], ["05", "Review feedback", "Get semantic evaluation and adaptive follow-ups when useful."], ["06", "Open your report", "Revisit saved feedback and interview history." ]].map(([number, title, text]) => <li key={number}><span className="workflow-number">{number}</span><div><h3>{title}</h3><p>{text}</p></div></li>)}</ol></section>
    <section className="why-section"><div className="why-copy"><p className="eyebrow">WHY PRACTICEROOM</p><h2>Practice with your own experience at the center.</h2><p>Generic prompts can only take you so far. PracticeRoom starts from the skills and projects you provide, then helps you explain your thinking with structured feedback.</p><ul><li><span>✓</span> Questions grounded in your resume facts</li><li><span>✓</span> Follow-ups that respond to your answer</li><li><span>✓</span> Written, spoken, and optional camera practice</li><li><span>✓</span> A clear record of feedback across sessions</li></ul><Link className="text-link" to="/about">Learn about our purpose <NavIcon name="arrow" /></Link></div><div className="why-quote"><span className="quote-mark">“</span><p>Build a clearer way to talk about what you know, how you work, and what you want to learn next.</p><div className="quote-rule" /><small>THE PRACTICEROOM APPROACH</small></div></section>
    <section className="public-section about-section"><div className="about-card"><div className="about-monogram">p<span>r</span></div><div><p className="eyebrow">ABOUT PRACTICEROOM</p><h2>Make interview preparation more thoughtful and accessible.</h2><p>PracticeRoom is built to help candidates prepare using their own resume evidence, practice at their own pace, and understand where an answer can become more complete. It is a practice tool, not a hiring system.</p><Link to="/about" className="text-link">Our purpose <NavIcon name="arrow" /></Link></div></div></section>
    <section className="public-section faq-section"><div className="section-intro"><p className="eyebrow">GOOD TO KNOW</p><h2>Frequently asked questions.</h2></div><div className="faq-list">{[
      ["What is PracticeRoom?", "A resume-based mock interview and skill-assessment platform for focused practice and structured coaching feedback."],
      ["How does resume-based question generation work?", "The question service uses the skills, projects, education, and experience in your selected profile, plus any role context you provide."],
      ["Can I answer using my voice?", "Yes. Supported browsers can read questions aloud and capture microphone speech. You can edit the transcript before submitting, or type an answer."],
      ["Is camera mode compulsory?", "No. Camera mode is optional. Its video frames are processed in your browser for approximate face and head-direction cues."],
      ["How are answers evaluated?", "AI feedback covers technical correctness, understanding, relevance, completeness, practical application, and written clarity. It is guidance for practice."],
      ["Can I see my interview reports?", "Completed interviews and their available feedback can be revisited from interview history."],
    ].map(([question, answer]) => <details key={question}><summary>{question}<span>+</span></summary><p>{answer}</p></details>)}</div></section>
    <section className="closing-cta"><p className="eyebrow">YOUR NEXT PRACTICE STARTS HERE</p><h2>Bring your experience.<br />Build your confidence.</h2><p>Set up a focused mock interview from the resume you already have.</p><Link className="primary-button" to={user ? "/prepare" : "/register"}>{user ? "Prepare an interview" : "Create your account"} <NavIcon name="arrow" /></Link><small>No job-placement promises. Just purposeful practice.</small></section>
  </PublicPageFrame>;
}

function PublicInfoPage({ page }) {
  const content = {
    features: { eyebrow: "THE PRACTICEROOM TOOLKIT", title: "Practice built around your experience.", description: "Explore the tools that connect resume evidence, live mock interviews, and structured feedback." },
    about: { eyebrow: "OUR PURPOSE", title: "Practice should help you understand your own story.", description: "PracticeRoom gives candidates a place to work through resume-grounded questions, explain their thinking, and review useful feedback at their own pace." },
    contact: { eyebrow: "CONTACT", title: "We welcome thoughtful feedback.", description: "A verified public contact channel has not been configured for this project yet. No contact form is shown because the application does not currently have a message-delivery endpoint." },
  }[page];
  return <PublicPageFrame><section className="public-info-hero"><p className="eyebrow">{content.eyebrow}</p><h1>{content.title}</h1><p>{content.description}</p>{page === "contact" && <div className="contact-config-note"><span className="feature-icon"><NavIcon name="mail" /></span><div><strong>Contact details are not configured</strong><p>Before publication, the project owner should replace this note with a verified email or support channel. No address, phone number, or office location is assumed.</p></div></div>}{page === "about" && <p className="draft-label">PracticeRoom is a practice product, not a hiring decision system.</p>}</section>{page === "features" && <section className="public-section features-section"><div className="feature-grid">{PUBLIC_FEATURES.map((feature, index) => <article className="feature-card" key={feature.title}><span className="feature-icon"><NavIcon name={feature.icon} /></span><span className="feature-index">0{index + 1}</span><h3>{feature.title}</h3><p>{feature.text}</p></article>)}</div><p className="feature-footnote">Camera attention cues are approximate and informational, not a technical answer score.</p><Link to="/#how-it-works" className="text-link">See how it works <NavIcon name="arrow" /></Link></section>}{page === "about" && <section className="public-section about-detail"><article><h2>Ground the practice in what you have done.</h2><p>Resume profiles provide the skills and experience from which questions are generated. Candidates can review and correct extracted details before practice.</p></article><article><h2>Make room to improve.</h2><p>Voice playback, editable transcripts, optional camera cues, and saved reports support different ways to prepare. Feedback remains informational and does not predict hiring outcomes.</p></article><Link className="primary-button" to="/register">Create an account <NavIcon name="arrow" /></Link></section>}</PublicPageFrame>;
}

function LegalPage({ type }) {
  const privacy = type === "privacy";
  return <PublicPageFrame><section className="public-info-hero legal-hero"><p className="eyebrow">{privacy ? "PRIVACY" : "TERMS"} · DRAFT</p><h1>{privacy ? "Privacy policy" : "Terms of service"}</h1><p>Draft product information for the PracticeRoom presentation. This copy has not received legal review.</p></section><article className="legal-content">{privacy ? <>
    <h2>Information used to provide PracticeRoom</h2><p>PracticeRoom stores account details, uploaded resume files and extracted profile information, interview questions, submitted answers, evaluations, and reports so they can be used by your account.</p>
    <h2>AI question generation and evaluation</h2><p>Resume profile facts and your submitted answer text are sent to the configured AI provider for question generation and evaluation. Review the project’s deployment and provider configuration before using real personal information.</p>
    <h2>Voice and camera</h2><p>Speech recognition and speech playback use browser features where available. Camera mode processes video frames locally in the browser for approximate face presence and head direction. PracticeRoom does not record or store webcam images or video and does not send them to Gemini. The MediaPipe runtime may send general SDK usage and performance metrics to Google.</p>
    <h2>Your account and data</h2><p>Authentication and candidate ownership controls restrict resume and interview records to their account. Contact the project owner through a verified channel once one is configured to ask about account data.</p>
    <h2>Product status</h2><p>This page is a draft description of the current project behavior, not a complete privacy notice or legal advice.</p>
  </> : <>
    <h2>Practice use</h2><p>PracticeRoom provides mock interview questions and AI-generated coaching feedback for preparation. The feedback may be incomplete or incorrect and is not professional hiring advice.</p>
    <h2>Candidate-provided material</h2><p>Only upload resume material you are authorized to use. Keep your account credentials private and review your profile details before generating questions.</p>
    <h2>AI and browser features</h2><p>Question generation and answer evaluation depend on the configured AI provider. Voice and optional camera features depend on browser support and permissions. Camera attention cues are approximate and do not determine answer scores.</p>
    <h2>Availability and changes</h2><p>This project is provided as an evolving practice application. Features and availability may change as the project develops.</p>
    <h2>Draft status</h2><p>This page is preliminary product copy and has not received legal review.</p>
  </>}</article></PublicPageFrame>;
}

function NotFoundPage() {
  return <PublicPageFrame><section className="public-info-hero not-found-page"><p className="eyebrow">PAGE NOT FOUND</p><h1>This page isn’t here.</h1><p>The link may have changed. Return to the PracticeRoom home page or sign in to your workspace.</p><div className="hero-actions"><Link className="primary-button" to="/">Go home <NavIcon name="arrow" /></Link><Link className="secondary-button" to="/login">Sign in</Link></div></section></PublicPageFrame>;
}

function ProtectedLayout() {
  const { user, status } = useAuth();
  const location = useLocation();
  const access = protectedRouteState(status, user, `${location.pathname}${location.search}`);
  if (access.kind === "loading") return <main className="auth-screen"><div className="loading-card"><span className="spinner" />Restoring your secure session…</div></main>;
  if (access.kind === "redirect") return <Navigate to={access.to} replace state={{ from: access.from }} />;
  return <AppShell />;
}

function HomeRoute() {
  const { user, status } = useAuth();
  if (status === "loading") return <LandingPage />;
  return user ? <AppShell><DashboardPage /></AppShell> : <LandingPage />;
}

const NAV_ITEMS = [
  ["Overview", "/", "grid"], ["My resumes", "/resumes", "file"], ["Prepare interview", "/prepare", "spark"],
  ["Interview history", "/history", "clock"], ["Performance", "/performance", "chart"],
  ["Learning roadmap", "/roadmap", "book"], ["Settings", "/settings", "settings"],
];

function AppShell({ children }) {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [error, setError] = useState("");
  const location = useLocation();
  async function logout() {
    setError("");
    try { await signOut(); navigate("/", { replace: true }); }
    catch (logoutError) { setError(logoutError.message); }
  }
  return <div className="app-shell">
    {menuOpen && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}
    <aside className={`sidebar ${menuOpen ? "sidebar-open" : ""}`}>
      <Link to="/" className="brand-lockup" onClick={() => setMenuOpen(false)}><span className="brand-mark">P</span><span>Practice<span className="brand-light">Room</span></span></Link>
      <p className="nav-label">WORKSPACE</p>
      <nav className="side-nav" aria-label="Main navigation">{NAV_ITEMS.map(([label, to, icon]) => <Link key={to} to={to} onClick={() => setMenuOpen(false)} className={`nav-link ${location.pathname === to || (to !== "/" && location.pathname.startsWith(to)) ? "nav-active" : ""}`}><NavIcon name={icon} /><span>{label}</span></Link>)}</nav>
      <div className="sidebar-bottom"><div className="privacy-note"><span className="privacy-dot" /><span>Your workspace is private</span></div><small>Interview preparation workspace</small></div>
    </aside>
    <div className="app-main">
      <header className="topbar">
        <button className="icon-button mobile-menu-button" aria-label="Open navigation" onClick={() => setMenuOpen(true)}><NavIcon name="menu" /></button>
        <div className="topbar-context"><span className="topbar-kicker">CANDIDATE WORKSPACE</span><span className="topbar-divider">/</span><span>Personal development</span></div>
        <details className="account-menu" open={accountOpen} onToggle={(event) => setAccountOpen(event.currentTarget.open)}>
          <summary><span className="avatar">{user?.full_name?.slice(0, 1).toUpperCase() || "C"}</span><span className="account-name">{user?.full_name}</span><span className="chevron">⌄</span></summary>
          {accountOpen && <div className="account-popover"><strong>{user?.full_name}</strong><small>{user?.email}</small><Link to="/settings" onClick={() => setAccountOpen(false)}>Account settings</Link><button type="button" onClick={logout}>Sign out</button></div>}
        </details>
      </header>
      {error && <div className="shell-error" role="alert">{error}</div>}
      <main className="app-page-region">{children || <Outlet />}</main>
      <footer className="app-footer">AI-generated coaching feedback is for practice and is not a hiring decision.</footer>
    </div>
  </div>;
}

function NavIcon({ name }) {
  const paths = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    file: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h8" /></>,
    spark: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 15 .9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    chart: <><path d="M4 19V5M4 19h17" /><path d="m7 15 4-4 3 2 5-6" /></>,
    book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z" /><path d="M4 5.5v14A2.5 2.5 0 0 1 6.5 17H20" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.6a7 7 0 0 1-1.8 1l-.3 1.8h-2.8l-.3-1.8a7 7 0 0 1-1.8-1l-1.7.6-1.4-2.4L7.1 15a7 7 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.6a7 7 0 0 1 1.8-1l.3-1.8h2.8l.3 1.8a7 7 0 0 1 1.8 1l1.7-.6 1.4 2.4-1.4 1.1a7 7 0 0 1-.1 2Z" /></>,
    mic: <><rect x="9" y="2.5" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3.5M8.5 21.5h7" /></>,
    camera: <><path d="M4 7h3l1.5-2h7L17 7h3a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 4 7Z" /><circle cx="12" cy="13" r="3.4" /></>,
    layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
    report: <><path d="M5 3h10l4 4v14H5z" /><path d="M14 3v5h5M8 12h8M8 16h8" /></>,
    mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m4 7 8 6 8-6" /></>,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
  };
  return <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.grid}</svg>;
}

function DashboardPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => { requestJson("/dashboard").then(setData).catch((loadError) => setError(loadError.message)); }, []);
  if (error) return <Page title="Workspace overview" className="dashboard-page"><p className="error-banner" role="alert">{error}</p></Page>;
  if (!data) return <Page title="Workspace overview" className="dashboard-page"><LoadingState label="Loading your workspace…" /></Page>;
  const summary = data.summary;
  const firstName = data.user.full_name.split(/\s+/)[0];
  return <Page eyebrow="PRACTICEROOM / WORKSPACE" title="Workspace overview" description={`Good to see you, ${firstName}. Review your preparation activity and pick up where you left off.`} className="dashboard-page">
    <section className="dashboard-intro" aria-label="Interview preparation">
      <div className="dashboard-intro-copy">
        <span className="dashboard-index">PRACTICE WORKSPACE <span>01</span></span>
        <h2>Build confidence through deliberate practice.</h2>
        <p>Use your resume to create focused interview sessions, then review structured feedback.</p>
      </div>
      <Link to="/prepare" className="dashboard-start-link">Start a session <NavIcon name="arrow" /></Link>
    </section>
    <div className="stat-grid">
      <StatCard label="Resumes" value={summary.resume_count} caption={summary.resume_count === 1 ? "Profile ready to use" : "Profiles in your workspace"} icon="file" />
      <StatCard label="Interviews" value={summary.interview_count} caption={`${summary.completed_interview_count} completed`} icon="clock" />
      <StatCard label="Average score" value={summary.average_score == null ? "—" : `${summary.average_score}/10`} caption={summary.average_score == null ? "Complete an interview to get a score" : "Across completed reports"} icon="chart" />
    </div>
    <div className="dashboard-insights-grid">
      <section className="dashboard-score-panel" aria-labelledby="dashboard-score-heading">
        <div className="dashboard-panel-heading">
          <div><p className="eyebrow">PERFORMANCE</p><h2 id="dashboard-score-heading">Score trend</h2></div>
          <span className="dashboard-chart-period">LATEST REPORTS</span>
        </div>
        <ScoreTrendChart interviews={data.recent_interviews} />
      </section>
      <aside className="dashboard-next-steps" aria-labelledby="dashboard-next-heading">
        <div className="dashboard-panel-heading"><div><p className="eyebrow">WORKFLOW</p><h2 id="dashboard-next-heading">Next steps</h2></div><span className="dashboard-panel-mark" aria-hidden="true"><NavIcon name="layers" /></span></div>
        <ol className="dashboard-step-list">
          <li><Link to="/resumes"><span className="dashboard-step-number">01</span><span className="dashboard-step-copy"><strong>{summary.resume_count ? "Review your profiles" : "Add a resume profile"}</strong><small>{summary.resume_count ? `${summary.resume_count} ${summary.resume_count === 1 ? "profile" : "profiles"} available` : "Start with your experience and skills"}</small></span><NavIcon name="arrow" /></Link></li>
          <li><Link to="/prepare"><span className="dashboard-step-number">02</span><span className="dashboard-step-copy"><strong>Prepare an interview</strong><small>Choose a role and question set</small></span><NavIcon name="arrow" /></Link></li>
          <li><Link to="/history"><span className="dashboard-step-number">03</span><span className="dashboard-step-copy"><strong>Review your progress</strong><small>{summary.completed_interview_count ? `${summary.completed_interview_count} completed ${summary.completed_interview_count === 1 ? "report" : "reports"}` : "Reports appear after a session"}</small></span><NavIcon name="arrow" /></Link></li>
        </ol>
      </aside>
    </div>
    <section className="content-section dashboard-activity">
      <div className="section-heading"><div><p className="eyebrow">SESSION LOG</p><h2>Recent interviews</h2><p>Your latest practice sessions and reports.</p></div><Link to="/history" className="text-link">All sessions <NavIcon name="arrow" /></Link></div>
      {data.recent_interviews.length ? <InterviewList items={data.recent_interviews} /> : <EmptyState icon="clock" title="No sessions recorded" text="Your interview history will appear here after your first practice session." action={<Link className="secondary-button" to="/prepare">Create a session <NavIcon name="arrow" /></Link>} />}
    </section>
  </Page>;
}

function StatCard({ label, value, caption, icon }) {
  return <article className="stat-card"><span className="stat-label">{label}</span><span className="stat-icon"><NavIcon name={icon} /></span><strong className="stat-value">{value}</strong><span className="stat-caption">{caption}</span></article>;
}

function ScoreTrendChart({ interviews }) {
  const scoredInterviews = interviews
    .filter((item) => item.report_available && Number.isFinite(item.overall_score))
    .slice()
    .reverse();
  const plot = scoredInterviews.map((item, index) => {
    const score = Math.max(0, Math.min(10, item.overall_score));
    const x = scoredInterviews.length === 1 ? 330 : 54 + index * (560 / (scoredInterviews.length - 1));
    const y = 22 + (10 - score) * 12.4;
    const date = item.started_at ? new Date(item.started_at) : null;
    const label = date && !Number.isNaN(date.getTime())
      ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date)
      : `Session ${index + 1}`;
    return { x, y, score, label, sessionId: item.session_id };
  });
  const line = plot.map((point) => `${point.x},${point.y}`).join(" ");
  const area = plot.length > 1
    ? `M ${plot[0].x} 146 L ${plot.map((point) => `${point.x} ${point.y}`).join(" L ")} L ${plot.at(-1).x} 146 Z`
    : "";
  const chartDescription = plot.length
    ? `Scores for ${plot.length} recent completed ${plot.length === 1 ? "interview" : "interviews"}, shown oldest to newest.`
    : "No scored interview reports yet.";

  return <div className={`dashboard-chart-wrap${plot.length ? "" : " dashboard-chart-empty"}`}>
    {plot.length ? <>
      <svg className="dashboard-score-chart" viewBox="0 0 640 194" role="img" aria-label={chartDescription} preserveAspectRatio="none">
        <defs><linearGradient id="score-area-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#5c8fd0" stopOpacity=".2" /><stop offset="100%" stopColor="#5c8fd0" stopOpacity="0" /></linearGradient></defs>
        {[22, 84, 146].map((y, index) => <g key={y}><line x1="42" x2="620" y1={y} y2={y} className="dashboard-chart-gridline" /><text x="30" y={y + 3} textAnchor="end" className="dashboard-chart-axis-label">{10 - index * 5}</text></g>)}
        {area && <path d={area} fill="url(#score-area-fill)" />}
        {plot.length > 1 && <polyline points={line} className="dashboard-chart-line" />}
        {plot.map((point) => <g key={point.sessionId}>
          <title>{point.label}: {point.score.toFixed(1)} out of 10</title>
          <circle cx={point.x} cy={point.y} r="8" className="dashboard-chart-point-halo" />
          <circle cx={point.x} cy={point.y} r="4" className="dashboard-chart-point" />
          <text x={point.x} y={Math.max(14, point.y - 12)} textAnchor="middle" className="dashboard-chart-score">{point.score.toFixed(1)}</text>
          <text x={point.x} y="174" textAnchor="middle" className="dashboard-chart-date">{point.label}</text>
        </g>)}
      </svg>
      <div className="dashboard-chart-summary"><span><i aria-hidden="true" />Completed interview reports</span><span>{plot.length} {plot.length === 1 ? "report" : "reports"}</span></div>
    </> : <div className="dashboard-chart-placeholder">
      <div className="dashboard-chart-empty-mark" aria-hidden="true"><span /><span /><span /><span /><span /></div>
      <div><strong>Your score history will appear here</strong><p>Complete an interview to see report scores plotted over time.</p></div>
      <Link to="/prepare">Start practicing <NavIcon name="arrow" /></Link>
    </div>}
  </div>;
}

function LoadingState({ label = "Loading…" }) { return <div className="loading-inline"><span className="spinner" />{label}</div>; }

function EmptyState({ icon = "file", title, text, action }) {
  return <div className="empty-state"><span className="empty-icon"><NavIcon name={icon} /></span><h3>{title}</h3><p>{text}</p>{action}</div>;
}

function InterviewList({ items }) {
  return <div className="interview-list">{items.map((item) => <InterviewRow key={item.session_id} item={item} />)}</div>;
}

function InterviewRow({ item }) {
  const cancelled = item.status === "cancelled";
  const setupOnly = item.status === "active" && item.question_count === 0;
  const target = setupOnly ? `/prepare?candidate_id=${item.candidate_id}&session_id=${item.session_id}` : `/interview/${item.session_id}`;
  return <article className="interview-row"><span className="row-icon"><NavIcon name="file" /></span><div className="row-primary"><strong>{item.job_role || "Resume-based interview"}</strong><span>{item.profile_name} · {item.resume_name}</span></div><span className={`status-pill ${item.status === "completed" ? "status-complete" : cancelled ? "status-cancelled" : "status-active"}`}>{item.status === "completed" ? "Completed" : cancelled ? "Cancelled" : setupOnly ? "Not started" : "In progress"}</span><span className="row-date">{item.started_at ? new Date(item.started_at).toLocaleDateString() : "—"}</span>{item.overall_score != null && <span className="row-score">{item.overall_score}/10</span>}{item.report_available ? <Link className="row-action" to={`/report/${item.session_id}`}>Report <NavIcon name="arrow" /></Link> : cancelled ? <span className="row-action row-action-muted">Session ended</span> : <Link className="row-action" to={target}>{setupOnly ? "Prepare" : "Continue"} <NavIcon name="arrow" /></Link>}</article>;
}

function ResumesPage() {
  const [resumes, setResumes] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [uploadFile, setUploadFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadSession, setUploadSession] = useState(null);
  const [loadingError, setLoadingError] = useState("");
  async function loadResumes() {
    try { const result = await requestJson("/resumes"); setResumes(result.items); }
    catch (error) { setLoadingError(error.message); }
  }
  useEffect(() => { loadResumes(); }, []);
  const selected = resumes?.find((item) => item.candidate_id === selectedId) || resumes?.[0] || null;
  async function upload(event) {
    event.preventDefault(); setUploadError("");
    if (!uploadFile) return setUploadError("Choose a PDF or DOCX resume first.");
    if (uploadFile.size > 10 * 1024 * 1024) return setUploadError("The resume must be 10 MB or smaller.");
    setUploading(true);
    const form = new FormData(); form.append("file", uploadFile);
    try {
      const result = await requestJson("/resume/upload", { method: "POST", body: form });
      setUploadSession(result);
      setSelectedId(result.candidate_id);
      setUploadFile(null);
      await loadResumes();
    } catch (error) { setUploadError(error.message); }
    finally { setUploading(false); }
  }
  return <Page eyebrow="RESUME LIBRARY" title="My resumes" description="Review and correct extracted details before you use a profile for interview preparation." actions={<Link className="primary-button" to="/prepare">Prepare interview</Link>}>
    <section className="upload-card"><div className="section-heading"><div><h2>Add a resume</h2><p>PDF or DOCX · up to 10 MB</p></div><span className="subtle-badge">Private to your account</span></div><form className="resume-upload-form" onSubmit={upload}><label className="file-picker"><NavIcon name="file" /><span>{uploadFile?.name || "Choose a resume file"}</span><input aria-label="Resume file" type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(event) => { setUploadFile(event.target.files[0] || null); setUploadError(""); setUploadSession(null); }} /></label><button className="secondary-button" type="submit" disabled={uploading}>{uploading ? "Extracting profile…" : "Upload resume"}</button></form>{uploading && <p className="inline-note">Extracting text and profile details from your file…</p>}{uploadError && <p className="error-banner" role="alert">{uploadError}</p>}{uploadSession && <div className="success-banner" role="status">Resume saved. Review its profile, then <Link to={`/prepare?candidate_id=${uploadSession.candidate_id}&session_id=${uploadSession.session_id}`}>prepare an interview from this upload</Link>.</div>}</section>
    {loadingError && <p className="error-banner" role="alert">{loadingError}</p>}
    {resumes === null ? <LoadingState label="Loading your resumes…" /> : resumes.length === 0 ? <EmptyState title="No resumes yet" text="Upload a resume to create your first editable candidate profile." /> : <div className="resume-layout"><div className="resume-list">{resumes.map((item) => <button key={item.candidate_id} className={`resume-list-item ${selected?.candidate_id === item.candidate_id ? "resume-selected" : ""}`} onClick={() => { setSelectedId(item.candidate_id); setUploadSession(null); }}><span className="resume-mini-icon"><NavIcon name="file" /></span><span><strong>{item.filename || "Resume profile"}</strong><small>{item.name || "Name not detected"}</small></span><span className="resume-skill-count">{item.skills.length} skills</span></button>)}</div>{selected && <ResumeEditor key={selected.candidate_id} resume={selected} onSaved={(updated) => setResumes((previous) => previous.map((item) => item.candidate_id === updated.candidate_id ? updated : item))} />}</div>}
  </Page>;
}

function ResumeEditor({ resume, onSaved }) {
  const [form, setForm] = useState({ name: resume.name || "", email: resume.email || "", phone: resume.phone || "", skills: (resume.skills || []).join("\n"), experience_years: resume.experience_years ?? "", experience: (resume.experience || []).join("\n"), education: (resume.education || []).join("\n"), projects: (resume.projects || []).join("\n"), domain_tags: (resume.domain_tags || []).join("\n") });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [editedFields, setEditedFields] = useState(resume.edited_fields || []);
  function change(key, value) { setForm((previous) => ({ ...previous, [key]: value })); }
  async function save(event) {
    event.preventDefault(); setSaving(true); setError(""); setMessage("");
    try {
      const data = { ...form, experience_years: form.experience_years === "" ? null : Number(form.experience_years) };
      for (const key of ["skills", "experience", "education", "projects", "domain_tags"]) data[key] = form[key].split("\n").map((item) => item.trim()).filter(Boolean);
      const updated = await requestJson(`/resumes/${resume.candidate_id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
      setEditedFields(updated.edited_fields);
      onSaved(updated);
      setMessage(`Profile saved. ${updated.edited_fields.length} field${updated.edited_fields.length === 1 ? "" : "s"} differ from extracted values.`);
    } catch (error) { setError(error.message); }
    finally { setSaving(false); }
  }
  const fields = [["skills", "Skills", "One skill per line"], ["experience", "Work experience and internships", "One role or achievement per line"], ["education", "Education", "Degree, institution and year may be included"], ["projects", "Projects", "One project per line"], ["domain_tags", "Relevant domains", "One domain per line"]];
  return <section className="profile-editor"><div className="section-heading"><div><p className="eyebrow">PROFILE REVIEW</p><h2>{resume.name || "Resume profile"}</h2></div><a className="text-link" href={`/api/resumes/${resume.candidate_id}/file`} target="_blank" rel="noreferrer">View original <NavIcon name="arrow" /></a></div><div className="extraction-legend"><span className="legend-dot" /> Extracted from resume <span className="legend-edited">Edited</span> Values you change are marked as candidate-corrected and used for future interviews.</div><form className="profile-edit-form" onSubmit={save}>
    <div className="edit-grid"><label>Name {editedFields.includes("name") && <span className="field-edited">Corrected</span>}<input value={form.name} maxLength={255} onChange={(event) => change("name", event.target.value)} /></label><label>Email {editedFields.includes("email") && <span className="field-edited">Added / edited</span>}<input type="email" value={form.email} maxLength={320} onChange={(event) => change("email", event.target.value)} placeholder="Add contact email" /></label><label>Phone {editedFields.includes("phone") && <span className="field-edited">Added / edited</span>}<input value={form.phone} maxLength={40} onChange={(event) => change("phone", event.target.value)} placeholder="Add contact phone" /></label><label>Years of experience {editedFields.includes("experience_years") && <span className="field-edited">Corrected</span>}<input type="number" min="0" max="80" step="0.5" value={form.experience_years} onChange={(event) => change("experience_years", event.target.value)} /></label></div>
    <div className="edit-grid edit-grid-wide">{fields.map(([key, label, hint]) => <label key={key}>{label} {editedFields.includes(key) && <span className="field-edited">Corrected</span>}<textarea rows={key === "skills" ? 5 : 4} value={form[key]} onChange={(event) => change(key, event.target.value)} /><small>{hint}</small></label>)}</div>
    {error && <p className="error-banner" role="alert">{error}</p>}{message && <p className="success-banner" role="status">{message}</p>}<div className="editor-actions"><button className="primary-button" type="submit" disabled={saving}>{saving ? "Saving profile…" : "Save profile changes"}</button><Link className="secondary-button" to={`/prepare?candidate_id=${resume.candidate_id}`}>Use for interview</Link></div>
  </form></section>;
}

function PreparePage() {
  const [searchParams] = useSearchParams();
  const [resumes, setResumes] = useState(null);
  const [candidateId, setCandidateId] = useState(Number(searchParams.get("candidate_id")) || "");
  const [sessionId, setSessionId] = useState(Number(searchParams.get("session_id")) || null);
  const [jobRole, setJobRole] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const [count, setCount] = useState(5);
  const [interviewMode, setInterviewMode] = useState("voice");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [generated, setGenerated] = useState(null);
  useEffect(() => { requestJson("/resumes").then((result) => setResumes(result.items)).catch((loadError) => setError(loadError.message)); }, []);
  async function generate(event) {
    event.preventDefault(); setError(""); setBusy(true);
    let requestStage = "session";
    try {
      if (!candidateId) throw new Error("Choose a resume before preparing your interview.");
      let activeSessionId = sessionId;
      if (!activeSessionId) {
        const created = await requestJson(`/resumes/${candidateId}/sessions`, { method: "POST" });
        activeSessionId = created.session_id;
        setSessionId(activeSessionId);
      }
      requestStage = "generation";
      const result = await requestJson("/interview/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ candidate_id: Number(candidateId), session_id: activeSessionId, count, job_role: jobRole.trim() || null, job_description: jobDescription.trim() || null }) });
      setGenerated({ ...result, mode: interviewMode });
    } catch (generateError) {
      console.error("Question preparation request failed", {
        stage: requestStage,
        status: generateError.status,
        errorType: generateError.networkErrorType || generateError.name || "Error",
        message: generateError.message,
      });
      setError(questionGenerationErrorMessage(generateError, requestStage));
    }
    finally { setBusy(false); }
  }
  const selected = resumes?.find((item) => item.candidate_id === Number(candidateId));
  return <Page eyebrow="INTERVIEW PREPARATION" title="Set up your practice" description="Choose a corrected resume profile and optionally add the role context you want to practice against.">
    {resumes === null ? <LoadingState label="Loading your profiles…" /> : resumes.length === 0 ? <EmptyState title="Add a resume first" text="Your resume profile gives the question generator candidate-specific evidence." action={<Link className="primary-button" to="/resumes">Go to My resumes</Link>} /> : <form className="prepare-form" onSubmit={generate}>
      <section className="form-section"><div className="form-section-heading"><span className="step-number">01</span><div><h2>Choose a resume</h2><p>Questions use the profile you reviewed in My resumes.</p></div></div><label className="field-label" htmlFor="resume-select">Resume profile<select id="resume-select" value={candidateId} onChange={(event) => { setCandidateId(Number(event.target.value)); setSessionId(null); setGenerated(null); }}><option value="">Select a resume</option>{resumes.map((item) => <option key={item.candidate_id} value={item.candidate_id}>{item.name || item.filename || `Resume ${item.candidate_id}`} · {item.skills.length} skills</option>)}</select></label>{selected && <div className="selected-profile"><span className="resume-mini-icon"><NavIcon name="file" /></span><div><strong>{selected.filename || "Resume profile"}</strong><span>{selected.skills.slice(0, 6).join(" · ")}{selected.skills.length > 6 ? ` · +${selected.skills.length - 6} more` : ""}</span></div><Link to="/resumes">Review profile</Link></div>}</section>
      <section className="form-section"><div className="form-section-heading"><span className="step-number">02</span><div><h2>Choose interview context</h2><p>Leave both role fields empty for a resume-only practice session.</p></div></div><label className="field-label" htmlFor="job-role">Target role <span className="optional-label">Optional</span><input id="job-role" value={jobRole} maxLength={100} onChange={(event) => setJobRole(event.target.value)} placeholder="e.g. Python Developer" /></label><label className="field-label" htmlFor="job-description">Job description <span className="optional-label">Optional</span><textarea id="job-description" value={jobDescription} maxLength={8000} rows={6} onChange={(event) => setJobDescription(event.target.value)} placeholder="Paste the role requirements. Only this session's provided context is used." /></label></section>
      <fieldset className="form-section interview-mode-section"><legend>Choose interview mode</legend><p>Both modes use your existing personalized questions and AI feedback.</p><div className="mode-options"><label className={`mode-option ${interviewMode === "voice" ? "mode-selected" : ""}`}><input type="radio" name="interview-mode" value="voice" checked={interviewMode === "voice"} onChange={() => { setInterviewMode("voice"); setGenerated((previous) => previous ? { ...previous, mode: "voice" } : previous); }} /><span><strong>Voice Interview</strong><small>Spoken questions and microphone answers.</small></span></label><label className={`mode-option ${interviewMode === "camera" ? "mode-selected" : ""}`}><input type="radio" name="interview-mode" value="camera" checked={interviewMode === "camera"} onChange={() => { setInterviewMode("camera"); setGenerated((previous) => previous ? { ...previous, mode: "camera" } : previous); }} /><span><strong>Live Camera Interview</strong><small>Optional approximate local cues; the third distinct warning cancels this session.</small></span></label></div></fieldset>
      <section className="form-section form-section-last"><div className="form-section-heading"><span className="step-number">04</span><div><h2>Set interview length</h2><p>Choose a focused practice length.</p></div></div><div className="length-options">{[5, 7, 10].map((length) => <button type="button" key={length} onClick={() => setCount(length)} className={`length-option ${count === length ? "length-selected" : ""}`} aria-pressed={count === length}><strong>{length}</strong><span>questions</span></button>)}</div></section>
      {error && <p className="error-banner" role="alert">{error}</p>}
      {generated ? <div className="generation-success"><span className="success-check">✓</span><div><strong>{generated.questions.length} grounded questions are ready.</strong><p>{generated.mode === "camera" ? "Camera permission and local calibration will be requested when you start." : "Review the evidence before you begin. You can always come back to your saved answers."}</p></div><Link className="primary-button" to={`/interview/${generated.session_id}?mode=${generated.mode}`}>Start interview <NavIcon name="arrow" /></Link></div> : <button className="primary-button prepare-submit" type="submit" disabled={busy || !candidateId}>{busy ? "Preparing grounded questions…" : `Generate ${count} interview questions`}</button>}
    </form>}
  </Page>;
}

function VoiceAnswerControls({
  answer,
  voiceAnswer,
  savedVoiceAnswer,
  onTranscript,
  onCaptureComplete,
  onRecordingStart,
  onSpeak,
  onStopSpeech,
  speechState,
  questionId,
}) {
  const recognitionRef = useRef(null);
  const captureRef = useRef(null);
  const captureSessionRef = useRef(0);
  const captureFinalizedRef = useRef(true);
  const transcriptRef = useRef("");
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState("");
  const supported = Boolean(getSpeechRecognitionConstructor());

  useEffect(() => () => {
    captureSessionRef.current += 1;
    try { recognitionRef.current?.stop?.(); } catch { /* Recognition may already have stopped. */ }
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) void capture.stop();
  }, [questionId]);

  async function finishCapture() {
    if (captureFinalizedRef.current) return;
    captureFinalizedRef.current = true;
    const capture = captureRef.current;
    captureRef.current = null;
    let speechMetrics = null;
    try {
      if (capture) speechMetrics = await capture.stop();
    } catch {
      setNotice("Your spoken answer was captured, but local pause metrics could not be finished.");
    }
    onCaptureComplete({
      transcript: transcriptRef.current.trim(),
      speechMetrics,
    });
  }

  async function startListening() {
    const Recognition = getSpeechRecognitionConstructor();
    if (!Recognition) {
      setNotice("Speech recognition is not supported in this browser. Type your answer below.");
      return;
    }
    setNotice("");
    onRecordingStart();
    transcriptRef.current = "";
    captureFinalizedRef.current = false;
    const captureSession = ++captureSessionRef.current;
    try {
      captureRef.current = await startSpeechMetricsCapture();
    } catch {
      setNotice("Local pause metrics are unavailable; speech recognition can still capture your answer.");
    }
    if (captureSession !== captureSessionRef.current) {
      const capture = captureRef.current;
      captureRef.current = null;
      if (capture) void capture.stop();
      return;
    }
    const recognition = new Recognition();
    recognitionRef.current = recognition;
    recognition.lang = window.navigator.language || "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.onstart = () => setListening(true);
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results || []).map((result) => result[0]?.transcript || "").join(" ").trim();
      if (transcript) {
        transcriptRef.current = transcript;
        onTranscript(transcript);
      }
    };
    recognition.onerror = async (event) => {
      const messages = {
        "not-allowed": "Microphone access was denied. Allow microphone access in your browser settings or type your answer below.",
        "service-not-allowed": "The browser speech service is unavailable. Type your answer below.",
        "audio-capture": "No microphone was found. Connect a microphone or type your answer below.",
        network: "Speech recognition could not reach its service. Check your connection or type your answer below.",
        "no-speech": "No speech was detected. Try again or type your answer below.",
      };
      setNotice(messages[event.error] || "Speech recognition stopped. You can try again or type your answer below.");
      await finishCapture();
      setListening(false);
    };
    recognition.onend = async () => {
      await finishCapture();
      setListening(false);
    };
    try { recognition.start(); }
    catch {
      setNotice("The microphone could not start. Check browser permission or type your answer below.");
      await finishCapture();
      setListening(false);
    }
  }

  function stopListening() {
    recognitionRef.current?.stop?.();
  }

  return <div className="voice-controls" aria-label="Voice answer controls">
    <div className="voice-control-buttons">
      {listening
        ? <button type="button" className="voice-listening" onClick={stopListening} aria-label="Stop microphone">● Listening… Stop</button>
        : <button type="button" className="secondary-button" onClick={startListening} aria-label="Start microphone">🎙 {supported ? "Answer with microphone" : "Microphone unavailable"}</button>}
      <button type="button" className="secondary-button" onClick={onSpeak}>Replay question</button>
      <button type="button" className="secondary-button" onClick={onStopSpeech}>Stop speech</button>
    </div>
    <p className="voice-hint" role="status">{listening
      ? "Listening. Your transcript stays hidden and is sent only when you submit."
      : voiceAnswer
        ? `Voice answer ready to submit · ${voiceAnswer.trim().split(/\s+/).length} words · transcript hidden`
        : savedVoiceAnswer
          ? "A spoken answer is saved for this question. Its transcript stays hidden."
          : speechState === "speaking"
            ? "The interviewer is speaking. You can stop playback at any time."
            : speechState === "starting"
              ? "Starting question playback…"
              : answer.trim()
                ? "Type your answer below, or replace it with a hidden voice transcript."
                : "Speak your answer without displaying the transcript, or type it below."}</p>
    {!listening && <p className="voice-browser-note">Chrome speech recognition may use Chrome’s speech service. Pause timing is measured locally; raw audio is discarded. Only the transcript and approximate pause/speaking metrics are sent when you submit.</p>}
    {notice && <p className="voice-notice" role="alert">{notice}</p>}
  </div>;
}

function InterviewPage() {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const [interviewSearchParams, setInterviewSearchParams] = useSearchParams();
  const [cameraMode, setCameraMode] = useState(interviewSearchParams.get("mode") === "camera");
  const [interviewStarted, setInterviewStarted] = useState(interviewSearchParams.get("mode") !== "camera");
  const [attentionWarningCount, setAttentionWarningCount] = useState(0);
  const [attentionCancelState, setAttentionCancelState] = useState("none");
  const [attentionCancelError, setAttentionCancelError] = useState("");
  const attentionCancelLockRef = useRef(false);
  const pendingFollowupSpeechRef = useRef(null);
  const [speechState, setSpeechState] = useState("idle");
  const speechMountedRef = useRef(true);
  useEffect(() => {
    speechMountedRef.current = true;
    return () => {
      speechMountedRef.current = false;
      stopSpeech(window);
    };
  }, []);
  const [interview, setInterview] = useState(null);
  const [answers, setAnswers] = useState({});
  const [voiceAnswers, setVoiceAnswers] = useState({});
  const [skippedFollowups, setSkippedFollowups] = useState({});
  const [error, setError] = useState("");
  const [busyQuestion, setBusyQuestion] = useState(null);
  const [isCompleting, setIsCompleting] = useState(false);
  const [evaluationNotice, setEvaluationNotice] = useState("");
  const [currentIndex, setCurrentIndex] = useState(0);
  const [confirmingQuestionId, setConfirmingQuestionId] = useState(null);
  const [cancelReason, setCancelReason] = useState("attention_limit");

  async function cancelInterview(reason = "attention_limit") {
    if (attentionCancelLockRef.current) return;
    attentionCancelLockRef.current = true;
    setCancelReason(reason);
    setAttentionCancelState("saving");
    setAttentionCancelError("");
    try {
      await requestJson(`/interview/${sessionId}/cancel`, { method: "POST" });
      setInterview((previous) => previous ? { ...previous, status: "cancelled" } : previous);
      setAttentionCancelState("cancelled");
    } catch (cancelError) {
      attentionCancelLockRef.current = false;
      setAttentionCancelError(cancelError.message);
      setAttentionCancelState("failed");
    }
  }

  async function loadInterview(advanceToUnanswered = false) {
    try {
      const result = await requestJson(`/interview/${sessionId}`);
      setInterview(result);
      if (!result.questions.some((question) =>
        question.answers?.at(-1)?.evaluation_status === "in_progress",
      )) setEvaluationNotice("");
      if (pendingFollowupSpeechRef.current !== null) {
        const parentQuestionId = pendingFollowupSpeechRef.current;
        const parentQuestion = result.questions.find((question) => question.id === parentQuestionId);
        const followup = result.questions.find((question) =>
          question.is_followup && question.parent_question_id === parentQuestionId,
        );
        if (followup) {
          pendingFollowupSpeechRef.current = null;
          playQuestion(followup.question);
        } else if (parentQuestion?.answers?.at(-1)?.evaluation_status !== "in_progress") {
          pendingFollowupSpeechRef.current = null;
        }
      }
      if (result.status === "cancelled") {
        attentionCancelLockRef.current = true;
        setAttentionCancelState("cancelled");
        setCameraMode(false);
      }
      if (result.status === "completed") {
        setCameraMode(false);
        setInterviewStarted(true);
      }
      const primaryQuestions = result.questions.filter((question) => !question.is_followup);
      if (advanceToUnanswered) {
        const nextUnanswered = primaryQuestions.findIndex((question) => !question.answers?.length);
        setCurrentIndex(nextUnanswered >= 0 ? nextUnanswered : Math.max(0, primaryQuestions.length - 1));
      }
      setAnswers(Object.fromEntries(primaryQuestions.flatMap((question) => question.answers?.length
        ? [[question.id, question.answers.at(-1).voice_input ? "" : question.answers.at(-1).answer || ""]] : []).concat(
        result.questions.filter((question) => question.is_followup).flatMap((question) => question.answers?.length
          ? [[question.id, question.answers.at(-1).voice_input ? "" : question.answers.at(-1).answer || ""]] : []),
      )));
      setError("");
    } catch (loadError) { setError(loadError.message); }
  }

  useEffect(() => { loadInterview(true); }, [sessionId]);

  const hasPendingEvaluation = interview?.questions.some((question) =>
    question.answers?.at(-1)?.evaluation_status === "in_progress",
  ) || false;
  useEffect(() => {
    if (!hasPendingEvaluation) return undefined;
    const timer = window.setInterval(() => loadInterview(false), 2500);
    return () => window.clearInterval(timer);
  }, [sessionId, hasPendingEvaluation]);

  function setPlaybackState(state) {
    if (speechMountedRef.current) setSpeechState(state);
  }

  function playQuestion(text) {
    if (!speakText(text, window, setPlaybackState)) {
      setSpeechState("idle");
      return false;
    }
    return true;
  }

  function stopQuestionSpeech() {
    stopSpeech(window);
  }

  const primaryQuestionForSpeech = interview?.questions?.filter((question) => !question.is_followup)?.[currentIndex];
  useEffect(() => {
    if (primaryQuestionForSpeech?.question && (!cameraMode || interviewStarted)) playQuestion(primaryQuestionForSpeech.question);
  }, [primaryQuestionForSpeech?.id, cameraMode, interviewStarted]);

  async function submitAnswer(questionId) {
    setBusyQuestion(questionId);
    pendingFollowupSpeechRef.current = questionId;
    setError("");
    const capturedVoice = voiceAnswers[questionId];
    const isVoiceInput = Boolean(capturedVoice?.transcript?.trim());
    try {
      const result = await requestJson(`/interview/${sessionId}/answers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question_id: questionId,
          answer: isVoiceInput ? capturedVoice.transcript.trim() : answers[questionId] || "",
          voice_input: isVoiceInput,
          speech_metrics: isVoiceInput ? capturedVoice.speechMetrics : null,
        }),
      });
      setEvaluationNotice(result.evaluation_status === "in_progress" ? result.message || "" : "");
      setVoiceAnswers((previous) => {
        const next = { ...previous };
        delete next[questionId];
        return next;
      });
      if (result.follow_up_question?.question) {
        pendingFollowupSpeechRef.current = null;
        playQuestion(result.follow_up_question.question);
      }
      setConfirmingQuestionId(null);
      await loadInterview(true);
    } catch (submitError) { setError(submitError.message); }
    finally { setBusyQuestion(null); }
  }

  async function completeInterview() {
    if (isCompleting || busyQuestion !== null) return;
    const primaryQuestions = (interview?.questions || []).filter((question) => !question.is_followup);
    if (!primaryQuestions.length || primaryQuestions.some((question) => !question.answers?.length)) {
      setError("Save an answer for every primary question before completing the interview.");
      return;
    }
    const evaluationPending = (interview?.questions || []).some((question) =>
      question.answers?.at(-1)?.evaluation_status === "in_progress",
    );
    if (evaluationPending) {
      setError("Wait for pending answer submissions to finish before completing.");
      return;
    }
    setIsCompleting(true);
    setError("");
    try {
      await requestJson(`/interview/${sessionId}/complete`, { method: "POST" });
      setCameraMode(false);
      setInterviewStarted(true);
      const refreshed = await requestJson(`/interview/${sessionId}`);
      setInterview(refreshed);
      navigate(`/report/${sessionId}`);
    } catch (completionError) {
      setError(completionError.message);
      await loadInterview();
    } finally {
      setIsCompleting(false);
    }
  }

  return <Page title={cameraMode ? "Live camera interview" : "Voice interview"} eyebrow="PRACTICEROOM SESSION" description={`Session ${sessionId} · AI feedback is practice guidance. Written clarity reflects the submitted text; confidence and spoken communication are not assessed.`} className={`interview-page ${cameraMode ? "camera-interview-page" : "voice-interview-page"}`}>
    {attentionCancelState !== "none" ? <section className={`interview-cancel-panel ${attentionCancelState === "failed" ? "interview-cancel-panel-error" : ""}`} role={attentionCancelState === "failed" ? "alert" : "status"}>
      <span className="cancel-status-icon" aria-hidden="true">{attentionCancelState === "saving" ? "…" : attentionCancelState === "failed" ? "!" : "×"}</span>
      <div><p className="eyebrow">INTERVIEW ENDED</p><h2>{attentionCancelState === "saving" ? "Cancelling this interview…" : attentionCancelState === "failed" ? "Cancellation could not be saved" : "This interview was cancelled"}</h2>
        <p>{attentionCancelState === "saving"
          ? cancelReason === "tab_hidden"
            ? "The browser tab became hidden. The camera is off while we save the session status."
            : "The third camera attention reminder was reached. The camera is off while we save the session status."
          : attentionCancelState === "failed"
            ? `The interview was stopped in this browser, but the server did not confirm cancellation. ${attentionCancelError}`
            : interview?.status === "cancelled"
              ? "This session is closed and cannot accept more answers. Camera attention cues are approximate and may be incorrect."
              : cancelReason === "tab_hidden"
                ? "The browser tab became hidden. This session is closed and cannot accept more answers."
                : "The third camera attention reminder was reached. This session is closed and cannot accept more answers."}</p>
        {attentionCancelState === "failed" && <button className="secondary-button" type="button" onClick={() => cancelInterview(cancelReason)}>Retry saving cancellation</button>}
        {attentionCancelState === "cancelled" && <Link className="primary-button" to="/history">Return to interview history</Link>}
      </div>
    </section> : <>
    {error && <p className="error" role="alert">{error}</p>}
    {evaluationNotice && <p className="evaluation-notice" role="status">{evaluationNotice}</p>}
    <div className={`interview-stage ${cameraMode ? "camera-interview-stage" : "voice-interview-stage"}`}>
    {cameraMode && <aside className="camera-stage-side" aria-label="Camera and attention status"><CameraAttentionPanel
      onStarted={() => setInterviewStarted(true)}
      onFallback={() => {
        setCameraMode(false);
        setInterviewStarted(true);
        setInterviewSearchParams({}, { replace: true });
      }}
      onWarningCount={setAttentionWarningCount}
      onWarningLimitReached={() => cancelInterview("attention_limit")}
      onTabHidden={() => cancelInterview("tab_hidden")}
    /></aside>}
    <div className="interview-stage-main">
    {cameraMode && !interviewStarted && <div className="camera-start-hint" role="status"><span className="status-dot" /> Enable and calibrate your camera to begin. You can switch to voice-only mode at any time.</div>}
    {(!cameraMode || interviewStarted) && <>
    {!interview && !error && <p>Loading interview…</p>}
    {interview && interview.questions.filter((item) => !item.is_followup).length === 0 && <p>No questions have been generated for this session yet.</p>}
    {interview?.questions.some((item) => !item.is_followup) && (() => {
      const primaryQuestions = interview.questions.filter((item) => !item.is_followup);
      const question = primaryQuestions[currentIndex];
      const total = primaryQuestions.length;
      const allAnswered = primaryQuestions.every((item) => item.answers?.length);
      const sessionCompleted = interview.status === "completed";
      const answerPending = hasPendingEvaluation;
      const renderAnswerForm = (item, label) => {
        if (sessionCompleted) return null;
        const saved = item.answers?.at(-1);
        const retryAllowed = saved?.evaluation_status === "unavailable" || saved?.evaluation_status === "legacy";
        const canSubmit = !saved || retryAllowed;
        return <>
          <label htmlFor={`answer-${item.id}`}>{label} <span className="optional-label">Type instead</span></label>
          <textarea id={`answer-${item.id}`} maxLength={10000} rows={5} value={answers[item.id] || ""} onChange={(event) => {
            setAnswers((previous) => ({ ...previous, [item.id]: event.target.value }));
            setVoiceAnswers((previous) => {
              const next = { ...previous };
              delete next[item.id];
              return next;
            });
          }} />
          <VoiceAnswerControls
            answer={answers[item.id] || ""}
            voiceAnswer={voiceAnswers[item.id]?.transcript || ""}
            savedVoiceAnswer={Boolean(saved?.voice_input)}
            onRecordingStart={() => {
              setAnswers((previous) => ({ ...previous, [item.id]: "" }));
              setVoiceAnswers((previous) => {
                const next = { ...previous };
                delete next[item.id];
                return next;
              });
            }}
            onTranscript={(transcript) => {
              setVoiceAnswers((previous) => ({
                ...previous,
                [item.id]: { ...previous[item.id], transcript },
              }));
            }}
            onCaptureComplete={({ transcript, speechMetrics }) => {
              if (!transcript) return;
              setVoiceAnswers((previous) => ({
                ...previous,
                [item.id]: { transcript, speechMetrics },
              }));
            }}
            onSpeak={() => { if (!playQuestion(item.question)) setError("Spoken playback is unavailable in this browser. You can still read and answer the question."); }}
            onStopSpeech={stopQuestionSpeech}
            speechState={speechState}
            questionId={item.id}
          />
          {saved?.evaluation_status === "in_progress" && <p role="status">Evaluation is in progress. Your answer is saved. You can continue to the next question.</p>}
          {canSubmit && (confirmingQuestionId === item.id
            ? <div className="answer-confirmation" role="group" aria-label="Confirm answer submission"><span>{voiceAnswers[item.id]?.transcript ? "Submit captured voice answer? The transcript remains hidden." : "Submit this answer for AI evaluation?"}</span><button type="button" disabled={busyQuestion === item.id} onClick={() => submitAnswer(item.id)}>{busyQuestion === item.id ? "Saving and evaluating…" : "Confirm & submit"}</button><button type="button" className="secondary-button" onClick={() => setConfirmingQuestionId(null)}>Keep editing</button></div>
            : <button type="button" disabled={busyQuestion === item.id || (!(answers[item.id] || "").trim() && !(voiceAnswers[item.id]?.transcript || "").trim())} onClick={() => setConfirmingQuestionId(item.id)}>{saved?.evaluation_status === "legacy" ? "Review evaluation" : retryAllowed ? "Review retry" : "Review & submit answer"}</button>)}
        </>;
      };
      return <section className="question-card" key={question.id}>
      <p className="eyebrow">Question {currentIndex + 1} of {total}</p>
      <progress className="interview-progress" value={currentIndex + 1} max={total} aria-label={`Question ${currentIndex + 1} of ${total}`} />
      <p className="eyebrow">{question.category || "Interview question"} · {question.difficulty}</p>
      <h2>{question.question}</h2>
      <div className="question-speech-actions"><button type="button" className="secondary-button" onClick={() => { if (!playQuestion(question.question)) setError("Spoken playback is unavailable in this browser."); }}>▶ Play question</button><button type="button" className="secondary-button" onClick={stopQuestionSpeech}>■ Stop speech</button></div>
      <p className="skill-tags">Skills: {(question.skill_tags || question.expected_concepts || []).join(", ")}</p>
      <GroundingFacts facts={question.supporting_facts} />
      {question.answers.map((item) => <EvaluationPanel key={item.id} answer={item} />)}
      {renderAnswerForm(question, "Your answer")}
      {(question.follow_ups || []).map((followup) => <article className="follow-up-card" key={followup.id}>
        <p className="eyebrow">Optional follow-up · not counted in the primary interview total</p>
        <h3>{followup.question}</h3>
        <GroundingFacts facts={followup.supporting_facts} />
        {followup.answers.map((item) => <EvaluationPanel key={item.id} answer={item} />)}
        {skippedFollowups[followup.id]
          ? <div className="follow-up-skip-status"><p role="status">Optional follow-up skipped.</p><button type="button" className="secondary-button" onClick={() => setSkippedFollowups((previous) => ({ ...previous, [followup.id]: false }))}>Answer follow-up instead</button></div>
          : <>{renderAnswerForm(followup, "Your follow-up answer")}{!followup.answers?.length && !sessionCompleted && <button type="button" className="secondary-button" onClick={() => setSkippedFollowups((previous) => ({ ...previous, [followup.id]: true }))}>Skip optional follow-up</button>}</>}
      </article>)}
      <div className="question-navigation">
        <button type="button" className="secondary-button" disabled={currentIndex === 0} onClick={() => setCurrentIndex((index) => previousQuestionIndex(index, total))}>Previous question</button>
        {question.answers?.length > 0 && currentIndex < total - 1 && <button type="button" onClick={() => setCurrentIndex((index) => nextQuestionIndex(index, total))}>Next question</button>}
      </div>
      {allAnswered && !sessionCompleted && <section className="completion-panel">
        <p className="next-step" role="status">All primary interview answers are saved. Optional follow-ups may be answered or skipped.</p>
        {attentionWarningCount > 0 && <p className="camera-warning-count">Attention reminders: {attentionWarningCount} <span>Informational only; they do not affect answer evaluations or scores.</span></p>}
        {answerPending && <p role="status">Waiting for a pending answer evaluation to finish before completion.</p>}
        <button type="button" className="complete-interview-button" disabled={isCompleting || busyQuestion !== null || answerPending} onClick={completeInterview}>{isCompleting ? "Completing interview…" : "Complete Interview & View Report"}</button>
      </section>}
      {sessionCompleted && <Link className="complete-interview-button button-link" to={`/report/${sessionId}`}>View final report</Link>}
    </section>;
    })()}
    </>}
    </div>
    </div>
    </>}
  </Page>;
}

function ReportPage() {
  const { sessionId } = useParams();
  const [report, setReport] = useState(null);
  const [sessionContext, setSessionContext] = useState(null);
  const [error, setError] = useState("");
  const [feedbackFilter, setFeedbackFilter] = useState("all");
  const [selectedDimension, setSelectedDimension] = useState("");
  useEffect(() => {
    let active = true;
    setReport(null);
    setSessionContext(null);
    setError("");
    setFeedbackFilter("all");
    setSelectedDimension("");
    requestJson(`/interview/${sessionId}/report`)
      .then((result) => { if (active) setReport(result); })
      .catch((loadError) => { if (active) setError(loadError.message); });
    requestJson(`/interview/${sessionId}`)
      .then((result) => { if (active) setSessionContext(result); })
      .catch(() => {});
    return () => { active = false; };
  }, [sessionId]);

  const questionResults = report?.summary.question_results || [];
  const visibleQuestionResults = questionResults.filter((item) => {
    if (feedbackFilter === "scored") return Boolean(item.evaluation);
    if (feedbackFilter === "unavailable") return !item.evaluation;
    return true;
  });
  const sessionQuestions = sessionContext?.questions || [];
  const dimensionScores = report?.summary.dimension_scores || {};

  return <Page title="Interview performance report">
    {error && <p className="error" role="alert">{error}</p>}
    {!report && !error && <p>Loading interview report…</p>}
    {sessionContext && <section className="report-summary">
      <p className="eyebrow">Resume profile linked to session {sessionContext.session_id} · candidate record {sessionContext.candidate_id}</p>
      {sessionContext.job_role && <p>Target role: {sessionContext.job_role}</p>}
      {sessionContext.profile?.skills?.length > 0 && <p>Skills: {sessionContext.profile.skills.join(", ")}</p>}
      {sessionContext.profile?.projects?.length > 0 && <><strong>Projects on the linked profile</strong><ul>{sessionContext.profile.projects.map((fact, index) => <li key={`project-${index}`}>{fact}</li>)}</ul></>}
      {!sessionContext.profile && <p>Profile details are not available for this session.</p>}
    </section>}
    {report && <>
      <section className="report-summary">
        <div className="report-overview-heading"><div><p className="eyebrow">SESSION {sessionId} · COMPLETED</p>
          {typeof report.overall_score === "number"
            ? <h2>Overall semantic score: {report.overall_score}/10</h2>
            : <h2>Overall score unavailable</h2>}
          {report.summary.overall_score === null && <p>No semantic evaluations were available, so an overall score was not calculated.</p>}
        </div><span className="report-completion-mark" aria-hidden="true">✓</span></div>
        <div className="report-stat-row"><div><strong>{report.summary.primary_answered_count}/{report.summary.primary_question_count}</strong><span>primary answers saved</span></div><div><strong>{report.summary.semantic_evaluation_count}</strong><span>evaluations available</span></div>{report.generated_at && <div><strong>{new Date(report.generated_at).toLocaleDateString()}</strong><span>report created</span></div>}</div>
        {report.summary.evaluation_unavailable_count > 0 && <p>{report.summary.evaluation_unavailable_count} primary answers have no semantic score. Saved answers are preserved.</p>}
        {Object.keys(dimensionScores).length > 0 && <>
          <div className="report-dimension-grid" aria-label="Interactive evaluation dimension scores">{Object.entries(dimensionScores).map(([dimension, score]) => <button type="button" className={`report-dimension ${selectedDimension === dimension ? "report-dimension-selected" : ""}`} key={dimension} aria-pressed={selectedDimension === dimension} onClick={() => setSelectedDimension((current) => current === dimension ? "" : dimension)}>
            <span>{dimension.replaceAll("_", " ")}</span><strong>{score}/10</strong><progress max="10" value={score} aria-label={`${dimension.replaceAll("_", " ")} score ${score} out of 10`} />
          </button>)}</div>
          {selectedDimension && <p className="report-dimension-note" role="status">Showing the {selectedDimension.replaceAll("_", " ")} score for each evaluated answer below. Select the score again to clear.</p>}
        </>}
      </section>
      <div className="report-feedback-heading"><div><p className="eyebrow">ANSWER-BY-ANSWER</p><h2>Question feedback</h2></div><label>Show<select aria-label="Filter question feedback" value={feedbackFilter} onChange={(event) => setFeedbackFilter(event.target.value)}><option value="all">All questions</option><option value="scored">Scored answers</option><option value="unavailable">Needs review</option></select></label></div>
      <p className="report-result-count" role="status">Showing {visibleQuestionResults.length} of {questionResults.length} primary questions</p>
      {visibleQuestionResults.map((item, index) => {
        const sessionQuestion = sessionQuestions.find((question) => question.id === item.question_id);
        const questionText = sessionQuestion?.question;
        const submittedAnswer = sessionQuestion?.answers?.at(-1);
        const activeScore = selectedDimension ? item.evaluation?.[selectedDimension] : null;
        const questionNumber = questionResults.findIndex((result) => result.question_id === item.question_id) + 1;
        return <details className="report-question" key={item.question_id}>
          <summary><span className="report-question-title"><small>QUESTION {questionNumber} · {item.category || "Interview question"}</small><strong>{questionText || `Question ${item.question_id}`}</strong></span><span className={`report-question-score ${item.evaluation ? "" : "report-question-score-muted"}`}>{activeScore != null ? `${activeScore}/10` : item.evaluation ? `${item.evaluation.overall_score}/10` : "No score"}</span></summary>
          <div className="report-question-content"><p className="eyebrow">{item.difficulty} · {item.evaluation_status}</p><GroundingFacts facts={item.supporting_facts} />
            {submittedAnswer?.voice_input && <SpeechMetricsPanel metrics={submittedAnswer.speech_metrics} />}
            {item.evaluation
              ? <EvaluationPanel answer={{ evaluation: item.evaluation, evaluation_status: item.evaluation_status }} />
              : <p>No semantic score is available for this answer.</p>}
          </div>
        </details>;
      })}
      {visibleQuestionResults.length === 0 && <EmptyState title="No questions in this filter" text="Choose another feedback filter to see the rest of this report." />}
      {report.summary.follow_up_results?.length > 0 && <>
        <h2>Optional follow-up feedback</h2>
        {report.summary.follow_up_results.map((item) => <article className="report-question" key={item.question_id}>
          <details><summary><span className="report-question-title"><small>FOLLOW-UP FOR QUESTION {item.parent_question_id}</small><strong>{sessionQuestions.find((question) => question.id === item.question_id)?.question || `Follow-up ${item.question_id}`}</strong></span><span className="report-question-score">{item.evaluation ? `${item.evaluation.overall_score}/10` : "No score"}</span></summary>
            <div className="report-question-content"><p className="eyebrow">{item.evaluation_status}</p>
              {sessionQuestions.find((question) => question.id === item.question_id)?.answers?.at(-1)?.voice_input
                && <SpeechMetricsPanel metrics={sessionQuestions.find((question) => question.id === item.question_id)?.answers?.at(-1)?.speech_metrics} />}
              {item.evaluation
              ? <EvaluationPanel answer={{ evaluation: item.evaluation, evaluation_status: item.evaluation_status }} />
              : <p>{item.answer_id ? "An answer was saved, but semantic evaluation is not available." : "No answer was submitted for this optional follow-up."}</p>}</div>
          </details>
        </article>)}
      </>}
      <Link className="button-link" to={`/interview/${sessionId}`}>Review interview answers</Link>
    </>}
  </Page>;
}

function HistoryPage() {
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const pageSize = 10;
  useEffect(() => {
    setData(null); setError("");
    requestJson(`/interviews?status=${status}&sort=${sort}&page=${page}&page_size=${pageSize}`)
      .then(setData).catch((loadError) => setError(loadError.message));
  }, [status, sort, page]);
  return <Page eyebrow="YOUR INTERVIEWS" title="Interview history" description="Resume a practice session or revisit a completed report.">
    <div className="history-controls"><label>Status<select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="all">All interviews</option><option value="active">In progress</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></label><label>Sort<select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1); }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label></div>
    {error && <p className="error-banner" role="alert">{error}</p>}{!data && !error ? <LoadingState label="Loading your interview history…" /> : data?.items.length ? <><InterviewList items={data.items} /><div className="pagination"><span>Showing {((page - 1) * pageSize) + 1}–{Math.min(page * pageSize, data.total)} of {data.total}</span><div><button className="secondary-button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button><button className="secondary-button" disabled={page * pageSize >= data.total} onClick={() => setPage((value) => value + 1)}>Next</button></div></div></> : data && <EmptyState title="No interviews match this view" text="Try another filter or prepare a new practice interview." action={<Link className="primary-button" to="/prepare">Prepare interview</Link>} />}
  </Page>;
}

function PerformancePage() {
  const [performance, setPerformance] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const history = await requestJson("/interviews?status=completed&page=1&page_size=50&sort=newest");
        const reports = await Promise.all(history.items.filter((item) => item.report_available).map((item) => requestJson(`/interview/${item.session_id}/report`)));
        const dimensions = ["technical_correctness", "conceptual_understanding", "relevance", "completeness", "practical_application", "communication_clarity"];
        const averages = Object.fromEntries(dimensions.map((key) => {
          const values = reports.map((report) => report.summary.dimension_scores?.[key]).filter((value) => typeof value === "number");
          return [key, values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10 : null];
        }));
        if (active) setPerformance({ reports: reports.length, dimensions: averages });
      } catch (loadError) { if (active) setError(loadError.message); }
    }
    load(); return () => { active = false; };
  }, []);
  return <Page eyebrow="PERFORMANCE" title="Performance overview" description="A summary of saved semantic evaluation dimensions across your completed reports.">
    {error && <p className="error-banner" role="alert">{error}</p>}{!performance && !error ? <LoadingState label="Calculating from your saved reports…" /> : performance?.reports ? <><div className="insight-note"><strong>{performance.reports} completed report{performance.reports === 1 ? "" : "s"} included</strong><span>These averages describe AI-generated coaching feedback, not an objective measure of ability.</span></div><div className="dimension-grid">{Object.entries(performance.dimensions).map(([name, score]) => <article className="dimension-card" key={name}><span>{name.replaceAll("_", " ")}</span><strong>{score == null ? "—" : `${score}/10`}</strong><div className="dimension-track"><span style={{ width: `${score == null ? 0 : score * 10}%` }} /></div></article>)}</div><EmptyState icon="chart" title="Skill-level trends are not available yet" text="Reports currently score six answer dimensions. Skill-by-skill longitudinal analytics will appear after that assessment model is implemented." /></> : <EmptyState icon="chart" title="Complete an interview to see performance" text="Your scores will appear here only after a completed interview has saved semantic evaluations." action={<Link className="primary-button" to="/prepare">Prepare an interview</Link>} />}
  </Page>;
}

function RoadmapPage() {
  return <Page eyebrow="LEARNING" title="Learning roadmap" description="A future place for a practical plan based on your interview feedback."><EmptyState icon="book" title="Learning roadmaps are coming later" text="This milestone does not generate a learning plan or suggest external courses. Your saved reports remain available in Interview history." action={<Link className="secondary-button" to="/history">Review interview reports</Link>} /></Page>;
}

function SettingsPage() {
  const { user, saveAccount } = useAuth();
  const [fullName, setFullName] = useState(user.full_name);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function submit(event) {
    event.preventDefault(); setSaving(true); setError(""); setMessage("");
    try { await saveAccount(fullName.trim()); setMessage("Account profile updated."); }
    catch (saveError) { setError(saveError.message); }
    finally { setSaving(false); }
  }
  return <Page eyebrow="ACCOUNT" title="Settings" description="Manage the basic profile details associated with your account."><section className="settings-card"><form className="profile-edit-form" onSubmit={submit}><label className="field-label">Full name<input value={fullName} maxLength={120} onChange={(event) => setFullName(event.target.value)} required /></label><label className="field-label">Email address<input value={user.email} readOnly /><small>Email is used as your sign-in identifier and cannot be changed here.</small></label>{error && <p className="error-banner" role="alert">{error}</p>}{message && <p className="success-banner" role="status">{message}</p>}<button className="primary-button" type="submit" disabled={saving}>{saving ? "Saving…" : "Save account details"}</button></form><div className="security-callout"><strong>Account security</strong><p>Your login uses a server-managed session cookie. A password change and active-session management page are not included in this milestone.</p></div></section></Page>;
}

function GroundingFacts({ facts }) {
  if (!facts?.length) return <small className="grounding-note">No stored source citation (legacy question).</small>;
  return <details className="grounding-facts">
    <summary>Question grounding · {facts.map((fact) => `${fact.source}: ${fact.section}`).join("; ")}</summary>
    <ul>{facts.map((fact, index) => <li key={`${fact.source}-${fact.section}-${index}`}><strong>{fact.section}:</strong> {fact.fact}</li>)}</ul>
  </details>;
}

function EvaluationPanel({ answer }) {
  const evaluation = answer.evaluation;
  if (!evaluation) {
    if (answer.legacy_evaluation) {
      const coverage = answer.legacy_evaluation.evidence_coverage;
      return <div className="evaluation legacy-evaluation">
        <strong>Historical phrase coverage only{typeof coverage === "number" ? `: ${Math.round(coverage * 100)}%` : ""}</strong>
        <p>This is not a semantic score. Submit the saved answer again to request Gemini evaluation.</p>
      </div>;
    }
    return <div className="evaluation" role="status">
      {answer.evaluation_status === "in_progress" ? "Semantic evaluation is in progress." : "This answer is saved; semantic evaluation is not available yet."}
    </div>;
  }
  if (evaluation.evidence_coverage !== undefined) {
    return <div className="evaluation legacy-evaluation">This historical answer has literal evidence coverage only; no semantic score is available.</div>;
  }
  const dimensions = [
    ["Technical correctness", evaluation.technical_correctness],
    ["Conceptual understanding", evaluation.conceptual_understanding],
    ["Relevance", evaluation.relevance],
    ["Completeness", evaluation.completeness],
    ["Practical application", evaluation.practical_application],
    ["Written clarity", evaluation.communication_clarity],
  ];
  return <section className="evaluation" aria-label="Semantic answer evaluation">
    <div className="evaluation-score"><strong>Overall score: {evaluation.overall_score}/10</strong><span>{evaluation.summary}</span></div>
    <div className="score-grid">{dimensions.map(([label, score]) => <div key={label}><span>{label}</span><strong>{score}/10</strong></div>)}</div>
    {evaluation.strengths?.length > 0 && <div><strong>Strengths</strong><ul>{evaluation.strengths.map((item) => <li key={item}>{item}</li>)}</ul></div>}
    {evaluation.missing_concepts?.length > 0 && <div><strong>Areas to cover</strong><ul>{evaluation.missing_concepts.map((item) => <li key={item}>{item}</li>)}</ul></div>}
    {evaluation.technical_inaccuracies?.length > 0 && <div><strong>Technical inaccuracies</strong><ul>{evaluation.technical_inaccuracies.map((item) => <li key={item}>{item}</li>)}</ul></div>}
    {evaluation.improvement_suggestions?.length > 0 && <div><strong>Actionable suggestions</strong><ul>{evaluation.improvement_suggestions.map((item) => <li key={item}>{item}</li>)}</ul></div>}
    {evaluation.stronger_answer_example && <div><strong>Example of a stronger answer</strong><p>{evaluation.stronger_answer_example}</p></div>}
    {evaluation.follow_up_recommended && <p className="follow-up-label">An optional follow-up question is available below.</p>}
    <small>Scores are AI-generated guidance. Written clarity is not spoken communication skill; confidence is not measured.</small>
  </section>;
}

function SpeechMetricsPanel({ metrics }) {
  if (!metrics) return null;
  const items = [
    ["Pauses", metrics.pause_count],
    ["Total pause time", `${metrics.total_pause_seconds.toFixed(2)}s`],
    ["Longest pause", `${metrics.longest_pause_seconds.toFixed(2)}s`],
    ["Speaking time", `${metrics.speaking_duration_seconds.toFixed(2)}s`],
  ];
  return <section className="speech-metrics" aria-label="Descriptive speech metrics">
    <p className="eyebrow">SPEAKING PATTERN · APPROXIMATE</p>
    <div className="speech-metric-grid">{items.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
    <small>Measured locally from microphone activity. These observations are not a confidence score or an assessment of answer quality.</small>
  </section>;
}

export function App() {
  return <AuthProvider><BrowserRouter><Routes>
    <Route path="/" element={<HomeRoute />} />
    <Route path="/login" element={<AuthPage mode="login" />} />
    <Route path="/register" element={<AuthPage mode="register" />} />
    <Route path="/features" element={<PublicInfoPage page="features" />} />
    <Route path="/about" element={<PublicInfoPage page="about" />} />
    <Route path="/contact" element={<PublicInfoPage page="contact" />} />
    <Route path="/privacy" element={<LegalPage type="privacy" />} />
    <Route path="/terms" element={<LegalPage type="terms" />} />
    <Route element={<ProtectedLayout />}>
      <Route path="/upload" element={<Navigate to="/resumes" replace />} />
      <Route path="/resumes" element={<ResumesPage />} />
      <Route path="/prepare" element={<PreparePage />} />
      <Route path="/history" element={<HistoryPage />} />
      <Route path="/performance" element={<PerformancePage />} />
      <Route path="/roadmap" element={<RoadmapPage />} />
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="/interview/:sessionId" element={<InterviewPage />} />
      <Route path="/report/:sessionId" element={<ReportPage />} />
    </Route>
    <Route path="*" element={<NotFoundPage />} />
  </Routes></BrowserRouter></AuthProvider>;
}

const root = typeof document !== "undefined" ? document.getElementById("root") : null;
if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);
