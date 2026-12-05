import { useCallback, useEffect, useRef, useState } from "react";
import { Leaf, LoaderCircle, LogOut, RefreshCw } from "lucide-react";
import TaskApp, { ApiRequestError, type TaskApiClient, type TaskPreferences } from "../app/task-app";
import type { SessionResponse, UserPreferences } from "../shared/contracts";
import { LoginScreen, LogoutScreen, RegisterScreen, type LoginCredentials, type RegistrationDetails } from "./auth-screens";

type Route = "/login" | "/register" | "/logout" | "/app";
function currentRoute(): Route {
  const path = window.location.pathname.replace(/\/$/, "") || "/";
  return ["/login", "/register", "/logout", "/app"].includes(path) ? path as Route : "/app";
}
function message(error: unknown): string { return error instanceof Error ? error.message : "We couldn’t connect. Please try again."; }

export default function App() {
  const [route, setRoute] = useState<Route>(currentRoute);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [logoutComplete, setLogoutComplete] = useState(false);
  const sessionRef = useRef<SessionResponse | null>(null);
  const epoch = useRef(0);
  const sessionRequest = useRef(0);
  const pending = useRef(false);
  const preferencesQueue = useRef<Promise<void>>(Promise.resolve());
  const channel = useRef<BroadcastChannel | null>(null);
  const refreshSession = useRef<(() => Promise<void>) | null>(null);

  const navigate = useCallback((next: Route, replace = false) => {
    if (window.location.pathname !== next) window.history[replace ? "replaceState" : "pushState"]({}, "", next);
    setRoute(next); setFormError("");
  }, []);
  const commitSession = useCallback((next: SessionResponse) => { sessionRef.current = next; setSession(next); }, []);
  const expireSession = useCallback(() => {
    epoch.current++; commitSession({ authenticated: false }); preferencesQueue.current = Promise.resolve();
    setNotice("Your session has ended. Sign in again to continue."); setLoading(false); navigate("/login", true);
    // The cookie may have changed in another tab. Reconcile with the server
    // before offering a sign-in form for a potentially still-valid session.
    void refreshSession.current?.();
  }, [commitSession, navigate]);

  const apiClient: TaskApiClient = useCallback(async <T,>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const requestEpoch = epoch.current;
    const current = sessionRef.current;
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (current?.authenticated) headers["X-Daymark-Account"] = current.user.id;
    if (current?.authenticated && mutation) headers["X-CSRF-Token"] = current.csrfToken;
    const response = await fetch(path, { method, credentials: "same-origin", headers, cache: "no-store", ...(mutation || body !== undefined ? { body: JSON.stringify(body ?? {}) } : {}) });
    const data: unknown = await response.json().catch(() => ({ error: "The server returned an unexpected response. Please try again." }));
    if (requestEpoch !== epoch.current) {
      // Authentication responses can replace the shared browser cookie even
      // when their UI operation has become stale.
      if (mutation && path.startsWith("/api/auth/")) void refreshSession.current?.();
      throw new ApiRequestError("Your session changed. Please try again.", 409);
    }
    if (!response.ok) {
      if (response.status === 401 && current?.authenticated) expireSession();
      else if (response.status === 403) void refreshSession.current?.();
      throw new ApiRequestError(data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "Something went wrong. Please try again.", response.status);
    }
    return data as T;
  }, [expireSession]);

  const loadSession = useCallback(async (showLoading = true) => {
    const requestId = ++sessionRequest.current;
    const requestEpoch = epoch.current;
    if (showLoading) { setLoading(true); setSessionError(""); }
    try {
      const response = await fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error("We couldn’t check your session. Please try again.");
      const next: SessionResponse = await response.json();
      if (typeof next.authenticated !== "boolean") throw new Error("The server returned an unexpected response.");
      if (requestId !== sessionRequest.current || requestEpoch !== epoch.current) return;
      const previous = sessionRef.current;
      const previousIdentity = previous?.authenticated ? `${previous.user.id}:${previous.csrfToken}` : null;
      const nextIdentity = next.authenticated ? `${next.user.id}:${next.csrfToken}` : null;
      if (previousIdentity !== nextIdentity) {
        epoch.current++; preferencesQueue.current = Promise.resolve();
      }
      commitSession(next);
      if (!next.authenticated && previous?.authenticated) { setNotice("Your session has ended. Sign in again to continue."); navigate("/login", true); }
      setSessionError("");
    } catch (error) {
      if (requestId === sessionRequest.current && requestEpoch === epoch.current && showLoading) setSessionError(message(error));
    } finally {
      if (requestId === sessionRequest.current && requestEpoch === epoch.current) setLoading(false);
      // A detected account change also ends the initial loading state.
      else if (requestId === sessionRequest.current && sessionRef.current !== null) setLoading(false);
    }
  }, [commitSession, navigate]);
  refreshSession.current = () => loadSession();

  useEffect(() => {
    void loadSession();
    const popstate = () => { setRoute(currentRoute()); setFormError(""); };
    const pageshow = (event: PageTransitionEvent) => { if (event.persisted) void loadSession(); };
    const focus = () => { if (!pending.current) void loadSession(false); };
    window.addEventListener("popstate", popstate); window.addEventListener("pageshow", pageshow); window.addEventListener("focus", focus);
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("daymark-session");
      channel.current.onmessage = event => {
        if (event.data === "signed-out") expireSession();
        if (event.data === "session-changed") void loadSession();
      };
    }
    return () => { window.removeEventListener("popstate", popstate); window.removeEventListener("pageshow", pageshow); window.removeEventListener("focus", focus); channel.current?.close(); channel.current = null; };
  }, [loadSession, expireSession]);

  useEffect(() => {
    document.title = `${route === "/login" ? "Sign in" : route === "/register" ? "Create account" : route === "/logout" ? "Log out" : "Your workspace"} · Daymark`;
    if (loading || !session) return;
    if (session.authenticated && (route === "/login" || route === "/register")) navigate("/app", true);
    if (!session.authenticated && route === "/app") navigate("/login", true);
  }, [route, session, loading, navigate]);

  async function authenticate(kind: "login" | "register", values: LoginCredentials | RegistrationDetails) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setFormError("");
    try {
      const next = await apiClient<SessionResponse>(`/api/auth/${kind}`, "POST", values);
      if (!next.authenticated) throw new Error("We couldn’t start your session. Please try again.");
      epoch.current++; commitSession(next); setNotice(""); setLogoutComplete(false); preferencesQueue.current = Promise.resolve();
      navigate("/app", true); channel.current?.postMessage("session-changed");
    } catch (error) { setFormError(message(error)); }
    finally { pending.current = false; setBusy(false); }
  }

  async function logOut() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setFormError("");
    try {
      await apiClient("/api/auth/logout", "POST", {});
      epoch.current++; commitSession({ authenticated: false }); preferencesQueue.current = Promise.resolve();
      setLogoutComplete(true); setNotice(""); channel.current?.postMessage("signed-out"); navigate("/logout", true);
    } catch (error) { setFormError(message(error)); }
    finally { pending.current = false; setBusy(false); }
  }

  const savePreferences = useCallback((patch: Partial<TaskPreferences>): Promise<void> => {
    const requestEpoch = epoch.current;
    const run = preferencesQueue.current.catch(() => {}).then(async () => {
      if (requestEpoch !== epoch.current || !sessionRef.current?.authenticated) throw new ApiRequestError("Your session has ended.", 401);
      const result = await apiClient<{ preferences: UserPreferences }>("/api/preferences", "PATCH", patch);
      const current = sessionRef.current;
      if (requestEpoch === epoch.current && current?.authenticated) commitSession({ ...current, preferences: result.preferences });
    });
    preferencesQueue.current = run;
    return run;
  }, [apiClient, commitSession]);

  if (loading || sessionError || !session) return <main className="session-state"><div className="session-state-card"><span className="session-brand"><Leaf size={24} />Daymark</span>{sessionError ? <><h1>Let’s reconnect</h1><p role="alert">{sessionError}</p><button className="button primary" onClick={() => void loadSession()}><RefreshCw size={18} />Try again</button></> : <><LoaderCircle size={28} className="spin" /><h1>Opening your workspace</h1><p>One moment while we check your session.</p></>}</div></main>;
  if (route === "/logout") return <LogoutScreen busy={busy} error={formError} user={session.authenticated ? session.user : null} signedOut={logoutComplete || !session.authenticated} onConfirm={logOut} onCancel={() => navigate("/app", true)} onLogin={() => navigate("/login", true)} />;
  if (session.authenticated) return <TaskApp key={`${session.user.id}:${session.csrfToken}`} displayName={session.user.name} preview={false} apiClient={apiClient} preferences={session.preferences} onPreferencesChange={savePreferences} accountActions={<button type="button" className="workspace-logout" onClick={() => navigate("/logout")}><LogOut size={17} /><span>Log out</span></button>} />;
  if (route === "/register") return <RegisterScreen busy={busy} error={formError} onSubmit={values => authenticate("register", values)} onLogin={() => navigate("/login")} />;
  return <LoginScreen busy={busy} error={formError} notice={notice} onSubmit={values => authenticate("login", values)} onRegister={() => navigate("/register")} />;
}
