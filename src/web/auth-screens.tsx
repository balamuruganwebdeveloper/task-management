import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { CalendarDays, Check, CheckCircle2, Eye, EyeOff, Folder, Leaf, LoaderCircle, LockKeyhole, LogOut, ShieldCheck, Sparkles } from "lucide-react";
import "./auth.css";

export type LoginCredentials = { email: string; password: string };
export type RegistrationDetails = { name: string; email: string; password: string };
export type AuthUser = { name: string; email: string };

export type LoginScreenProps = {
  busy: boolean;
  error: string;
  notice?: string;
  onSubmit: (credentials: LoginCredentials) => Promise<void>;
  onRegister: () => void;
};

export type RegisterScreenProps = {
  busy: boolean;
  error: string;
  onSubmit: (details: RegistrationDetails) => Promise<void>;
  onLogin: () => void;
};

export type LogoutScreenProps = {
  busy: boolean;
  error: string;
  user?: AuthUser | null;
  signedOut: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
  onLogin: () => void;
};

type FieldErrors = Partial<Record<"name" | "email" | "password" | "confirmPassword", string>>;

function useAuthAction(busy: boolean, error: string) {
  const [pending, setPending] = useState(false);
  const [fallbackError, setFallbackError] = useState("");
  const operation = useRef(false);
  const mounted = useRef(true);
  const alertRef = useRef<HTMLDivElement>(null);
  const locked = busy || pending;
  const message = error || fallbackError;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (message && !locked) alertRef.current?.focus(); }, [message, locked]);

  async function run(action: () => Promise<void>, fallback: string) {
    if (busy || operation.current) return;
    operation.current = true;
    setPending(true);
    setFallbackError("");
    try { await action(); }
    catch (caught) { if (mounted.current) setFallbackError(caught instanceof Error && caught.message ? caught.message : fallback); }
    finally { operation.current = false; if (mounted.current) setPending(false); }
  }

  return { locked, pending, message, alertRef, run };
}

function Brand() {
  return <div className="auth-brand"><span className="auth-brand-icon" aria-hidden="true"><Check size={25} strokeWidth={3} /></span><span className="auth-brand-word">daymark<span>.</span></span></div>;
}

function AuthLayout({ children, kind }: { children: ReactNode; kind: "login" | "register" }) {
  return <main className={`auth-screen auth-screen-${kind}`}>
    <div className="auth-layout">
      <aside className="auth-story" aria-label="About Daymark">
        <Brand />
        <div className="auth-story-content"><p className="auth-story-eyebrow"><span />A LITTLE SPACE TO FOCUS</p><h2>Make space<br />for what matters.</h2><p className="auth-story-intro">Big plans or everyday little things. Bring your next steps into one calm, personal workspace.</p>
          <ul className="auth-benefits"><li><span className="auth-benefit-icon"><CheckCircle2 size={20} aria-hidden="true" /></span><div><strong>A clear next step</strong><p>Turn a busy day into a manageable list.</p></div></li><li><span className="auth-benefit-icon"><Folder size={20} aria-hidden="true" /></span><div><strong>A home for every idea</strong><p>Keep your projects and their tasks together.</p></div></li><li><span className="auth-benefit-icon"><CalendarDays size={20} aria-hidden="true" /></span><div><strong>A little room to plan</strong><p>See what’s coming and make time for it.</p></div></li></ul>
        </div>
        <p className="auth-story-footer"><Leaf size={17} aria-hidden="true" />Small steps add up.</p>
      </aside>
      <div className="auth-content">{children}<p className="auth-footnote"><LockKeyhole size={15} aria-hidden="true" /><span>Your personal workspace, kept private to your account.</span></p></div>
    </div>
  </main>;
}

function ErrorBanner({ message, id, alertRef }: { message: string; id: string; alertRef: RefObject<HTMLDivElement | null> }) {
  if (!message) return null;
  return <div id={id} ref={alertRef} className="auth-error-banner" role="alert" tabIndex={-1}>{message}</div>;
}

function PasswordField({ id, name, label, autoComplete, hint, error, disabled, minimum = 1, onChange }: {
  id: string;
  name: "password" | "confirmPassword";
  label: string;
  autoComplete: "current-password" | "new-password";
  hint?: string;
  error?: string;
  disabled: boolean;
  minimum?: number;
  onChange: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const description = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const passwordName = name === "confirmPassword" ? "confirmation password" : "password";
  return <div className="auth-field"><label htmlFor={id}>{label}</label><div className="auth-password-wrap"><input id={id} name={name} type={visible ? "text" : "password"} autoComplete={autoComplete} required minLength={minimum} spellCheck={false} autoCapitalize="none" autoCorrect="off" aria-invalid={Boolean(error)} aria-describedby={description} onChange={onChange} /><button type="button" className="auth-password-toggle" disabled={disabled} aria-label={`${visible ? "Hide" : "Show"} ${passwordName}`} aria-controls={id} onClick={() => { if (!disabled) setVisible(value => !value); }}>{visible ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}</button></div>{hint && <p className="auth-field-hint" id={`${id}-hint`}>{hint}</p>}{error && <p className="auth-field-error" id={`${id}-error`}>{error}</p>}</div>;
}

function emailError(email: string) {
  if (!email) return "Enter your email address.";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Enter a valid email address, like you@example.com.";
  return "";
}

function focusFirstInvalid(form: HTMLFormElement, errors: FieldErrors) {
  const first = Object.keys(errors)[0];
  if (first) (form.elements.namedItem(first) as HTMLElement | null)?.focus();
}

export function LoginScreen({ busy, error, notice, onSubmit, onRegister }: LoginScreenProps) {
  const id = useId();
  const [fields, setFields] = useState<FieldErrors>({});
  const action = useAuthAction(busy, error);
  const validationMessage = Object.keys(fields).length ? "Please check the highlighted fields." : "";

  function clearField(name: keyof FieldErrors) {
    setFields(previous => { if (!previous[name]) return previous; const next = { ...previous }; delete next[name]; return next; });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action.locked) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const email = String(values.get("email") || "").trim().toLowerCase();
    const password = String(values.get("password") || "");
    const next: FieldErrors = {};
    const invalidEmail = emailError(email);
    if (invalidEmail) next.email = invalidEmail;
    if (!password.length) next.password = "Enter your password.";
    else if (password.length > 128) next.password = "Your password must be 128 characters or fewer.";
    setFields(next);
    if (Object.keys(next).length) { focusFirstInvalid(form, next); return; }
    void action.run(() => onSubmit({ email, password }), "We couldn’t sign you in. Please try again.");
  }

  return <AuthLayout kind="login"><section className="auth-card" aria-labelledby={`${id}-title`}>
    <header className="auth-card-header"><p className="auth-eyebrow">WELCOME BACK</p><h1 id={`${id}-title`}>A fresh start<br className="auth-title-break" /> to your day.</h1><p>Sign in to your workspace and pick up where you left off.</p></header>
    {notice && <div className="auth-notice" role="status"><CheckCircle2 size={18} aria-hidden="true" /><span>{notice}</span></div>}
    <form className="auth-form" onSubmit={submit} noValidate aria-busy={action.locked}>
      <ErrorBanner id={`${id}-error`} message={validationMessage || action.message} alertRef={action.alertRef} />
      <fieldset className="auth-fields" disabled={action.locked} aria-label="Sign-in details">
        <div className="auth-field"><label htmlFor={`${id}-email`}>Email address</label><input id={`${id}-email`} name="email" type="email" autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={254} placeholder="you@example.com" aria-invalid={Boolean(fields.email)} aria-describedby={fields.email ? `${id}-email-error` : undefined} onChange={() => clearField("email")} />{fields.email && <p className="auth-field-error" id={`${id}-email-error`}>{fields.email}</p>}</div>
        <PasswordField id={`${id}-password`} name="password" label="Password" autoComplete="current-password" disabled={action.locked} error={fields.password} onChange={() => clearField("password")} />
        <button className="auth-button auth-button-primary auth-submit" type="submit" disabled={action.locked}>{action.locked ? <LoaderCircle size={18} className="auth-loading-icon" aria-hidden="true" /> : null}{action.locked ? "Signing in…" : "Sign in"}</button>
      </fieldset>
    </form>
    <p className="auth-switch">New to Daymark? <button type="button" disabled={action.locked} onClick={onRegister}>Create an account</button></p>
  </section></AuthLayout>;
}

export function RegisterScreen({ busy, error, onSubmit, onLogin }: RegisterScreenProps) {
  const id = useId();
  const [fields, setFields] = useState<FieldErrors>({});
  const action = useAuthAction(busy, error);
  const validationMessage = Object.keys(fields).length ? "Please check the highlighted fields." : "";

  function clearField(name: keyof FieldErrors) {
    setFields(previous => { if (!previous[name]) return previous; const next = { ...previous }; delete next[name]; return next; });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action.locked) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const name = String(values.get("name") || "").trim();
    const email = String(values.get("email") || "").trim().toLowerCase();
    const password = String(values.get("password") || "");
    const confirmation = String(values.get("confirmPassword") || "");
    const next: FieldErrors = {};
    if (!name) next.name = "Enter your name.";
    else if (name.length > 80) next.name = "Keep your name to 80 characters or fewer.";
    const invalidEmail = emailError(email);
    if (invalidEmail) next.email = invalidEmail;
    if (password.length < 12 || password.length > 128) next.password = "Choose a password with 12–128 characters.";
    if (!confirmation) next.confirmPassword = "Confirm your password.";
    else if (confirmation !== password) next.confirmPassword = "The passwords don’t match. Try entering them again.";
    setFields(next);
    if (Object.keys(next).length) { focusFirstInvalid(form, next); return; }
    void action.run(() => onSubmit({ name, email, password }), "We couldn’t create your account. Please try again.");
  }

  return <AuthLayout kind="register"><section className="auth-card auth-register-card" aria-labelledby={`${id}-title`}>
    <header className="auth-card-header"><p className="auth-eyebrow">MAKE YOURSELF AT HOME</p><h1 id={`${id}-title`}>Create your account.</h1><p>A little structure for your tasks. A little more room for everything else.</p></header>
    <form className="auth-form" onSubmit={submit} noValidate aria-busy={action.locked}>
      <ErrorBanner id={`${id}-error`} message={validationMessage || action.message} alertRef={action.alertRef} />
      <fieldset className="auth-fields" disabled={action.locked} aria-label="New account details">
        <div className="auth-field"><label htmlFor={`${id}-name`}>Your name</label><input id={`${id}-name`} name="name" type="text" autoComplete="name" required maxLength={80} placeholder="Alex Morgan" aria-invalid={Boolean(fields.name)} aria-describedby={fields.name ? `${id}-name-error` : undefined} onChange={() => clearField("name")} />{fields.name && <p className="auth-field-error" id={`${id}-name-error`}>{fields.name}</p>}</div>
        <div className="auth-field"><label htmlFor={`${id}-email`}>Email address</label><input id={`${id}-email`} name="email" type="email" autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={254} placeholder="you@example.com" aria-invalid={Boolean(fields.email)} aria-describedby={fields.email ? `${id}-email-error` : undefined} onChange={() => clearField("email")} />{fields.email && <p className="auth-field-error" id={`${id}-email-error`}>{fields.email}</p>}</div>
        <PasswordField id={`${id}-password`} name="password" label="Password" autoComplete="new-password" minimum={12} disabled={action.locked} error={fields.password} hint="Use 12–128 characters. Spaces are welcome." onChange={() => clearField("password")} />
        <PasswordField id={`${id}-confirm-password`} name="confirmPassword" label="Confirm password" autoComplete="new-password" minimum={12} disabled={action.locked} error={fields.confirmPassword} onChange={() => clearField("confirmPassword")} />
        <button className="auth-button auth-button-primary auth-submit" type="submit" disabled={action.locked}>{action.locked ? <LoaderCircle size={18} className="auth-loading-icon" aria-hidden="true" /> : <Sparkles size={18} aria-hidden="true" />}{action.locked ? "Creating your account…" : "Create account"}</button>
      </fieldset>
    </form>
    <p className="auth-switch">Already have an account? <button type="button" disabled={action.locked} onClick={onLogin}>Sign in</button></p>
  </section></AuthLayout>;
}

export function LogoutScreen({ busy, error, user, signedOut, onConfirm, onCancel, onLogin }: LogoutScreenProps) {
  const id = useId();
  const action = useAuthAction(busy, error);
  const canConfirm = !signedOut && Boolean(user);
  const initial = Array.from(user?.name.trim() || user?.email || "")[0]?.toUpperCase() || "";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canConfirm || action.locked) return;
    void action.run(onConfirm, "We couldn’t confirm that you’re logged out. Please try again.");
  }

  return <main className="auth-screen auth-screen-logout"><div className="auth-logout-shell"><Brand /><section className="auth-card auth-logout-card" aria-labelledby={`${id}-title`} aria-busy={action.locked}>
    <span className={`auth-logout-mark${signedOut ? " is-signed-out" : ""}`} aria-hidden="true">{signedOut ? <Check size={30} strokeWidth={2.3} /> : !user && busy ? <LoaderCircle size={28} className="auth-loading-icon" /> : <LogOut size={28} />}</span>
    <header className="auth-card-header"><p className="auth-eyebrow">A LITTLE PAUSE</p><h1 id={`${id}-title`}>{signedOut ? "You’re signed out." : canConfirm ? "Ready to log out?" : busy ? "Checking your session…" : "Your Daymark account."}</h1><p>{signedOut ? "Your workspace is saved for next time. Sign in again whenever you’re ready." : canConfirm ? "Your tasks and projects will be here when you come back." : busy ? "Just a moment while we check your sign-in status." : "Sign in to open your personal workspace."}</p></header>
    <ErrorBanner id={`${id}-error`} message={action.message} alertRef={action.alertRef} />
    {canConfirm && user && <div className="auth-account"><span className="auth-account-avatar" aria-hidden="true">{initial}</span><div><span className="auth-account-label">Currently signed in as</span><strong>{user.name}</strong><span className="auth-account-email">{user.email}</span></div></div>}
    {canConfirm ? <form onSubmit={submit}><fieldset className="auth-fields auth-logout-actions" disabled={action.locked} aria-label="Log out of your account"><button type="submit" className="auth-button auth-button-primary" disabled={action.locked}>{action.locked ? <LoaderCircle size={18} className="auth-loading-icon" aria-hidden="true" /> : <LogOut size={18} aria-hidden="true" />}{action.locked ? "Logging out…" : "Log out"}</button><button type="button" className="auth-button auth-button-secondary" disabled={action.locked} onClick={onCancel}>Stay signed in</button></fieldset></form> : (signedOut || !busy) && <button type="button" className="auth-button auth-button-primary auth-login-again" disabled={action.locked} onClick={onLogin}>{signedOut ? "Sign in again" : "Go to sign in"}</button>}
    {canConfirm && <p className="auth-logout-reassurance"><ShieldCheck size={16} aria-hidden="true" />Your workspace stays saved to your account.</p>}
  </section><p className="auth-logout-footer"><Leaf size={16} aria-hidden="true" />A little focus. A lot of progress.</p></div></main>;
}
