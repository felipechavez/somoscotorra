import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api/errors";
import { invitesApi } from "../api/client";
import type { Server } from "../api/types";
import { Alert } from "../components/Alert";
import { AuthLayout } from "../components/AuthLayout";
import { Field } from "../components/Field";
import { PasswordField } from "../components/PasswordField";
import { PasswordInput } from "../components/PasswordInput";
import { meetsPasswordPolicy, PASSWORD_MISMATCH_ERROR, PASSWORD_POLICY_ERROR } from "../components/passwordPolicy";
import { useAuth } from "../auth/AuthContext";
import { errorText } from "../hooks";

const INVITE_TITLE = "Te han invitado a Cotorra.";

function Splash() {
  return <p className="splash" role="status">Cargando…</p>;
}

interface LocationState {
  from?: string;
}

export function LoginPage() {
  const { status, login } = useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as LocationState | null)?.from ?? "/";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === "loading") return <Splash />;
  if (status === "authenticated") return <Navigate to={from} replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
      void navigate(from, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
      setBusy(false);
    }
  }

  const apiError = error instanceof ApiError ? error : null;
  return (
    <AuthLayout
      title="Vuelve a la conversación."
      subtitle="Tus canales siguen hablando. Entra para ponerte al día."
      footer={
        <p className="auth-switch">
          ¿No tienes cuenta? <Link to="/register" state={{ from }}>Regístrate</Link>
        </p>
      }
    >
      <form onSubmit={submit} noValidate>
        <Field label="Correo electrónico" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={apiError?.field("email")} />
        <PasswordInput label="Contraseña" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={apiError?.field("password")} />
        {error && !apiError?.hasFieldErrors && <Alert message={error.message} />}
        <button type="submit" disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
      </form>
    </AuthLayout>
  );
}

interface RegisterFormProps {
  initialCode: string;
  loginState?: LocationState;
  title: string;
  subtitle: string;
}

function RegisterForm({ initialCode, loginState, title, subtitle }: RegisterFormProps) {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState(initialCode);
  const [confirm, setConfirm] = useState("");
  const [invalid, setInvalid] = useState<{ password?: string | undefined; confirm?: string | undefined }>({});
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const found = {
      password: meetsPasswordPolicy(password) ? undefined : PASSWORD_POLICY_ERROR,
      confirm: password === confirm ? undefined : PASSWORD_MISMATCH_ERROR,
    };
    setInvalid(found);
    if (found.password || found.confirm) return;
    setBusy(true);
    try {
      await register(email, displayName, password, inviteCode.trim());
      void navigate("/", { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
      setBusy(false);
    }
  }

  const apiError = error instanceof ApiError ? error : null;
  return (
    <AuthLayout
      title={title}
      subtitle={subtitle}
      footer={
        <p className="auth-switch">
          ¿Ya tienes cuenta? <Link to="/login" state={loginState}>Inicia sesión</Link>
        </p>
      }
    >
      <form onSubmit={submit} noValidate>
        <Field label="Correo electrónico" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={apiError?.field("email")} />
        <Field label="Nombre visible" autoComplete="nickname" maxLength={32} value={displayName} onChange={(e) => setDisplayName(e.target.value)} error={apiError?.field("displayName")} />
        <PasswordField label="Contraseña" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={invalid.password ?? apiError?.field("password")} />
        <Field label="Repite la contraseña" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={invalid.confirm} />
        <Field label="Código de invitación (opcional)" autoComplete="off" value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} error={apiError?.field("inviteCode")} />
        {error && !apiError?.hasFieldErrors && <Alert message={error.message} />}
        <button type="submit" disabled={busy}>Crear cuenta</button>
      </form>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const { status } = useAuth();
  const from = (useLocation().state as LocationState | null)?.from;
  if (status === "loading") return <Splash />;
  if (status === "authenticated") return <Navigate to="/" replace />;
  return (
    <RegisterForm
      initialCode=""
      title="Únete a la conversación."
      subtitle="Crea tu cuenta y entra con tu comunidad."
      {...(from ? { loginState: { from } } : {})}
    />
  );
}

/** La API responde 403 al aceptar una invitación solo cuando hay un veto vigente en ese servidor. */
const BANNED_INVITE_TEXT = "Te han vetado de este servidor: no puedes entrar con una invitación mientras dure el veto.";

/** Enlace de invitación: sin sesión, registro con el código relleno; con sesión, acepta y entra al servidor. */
export function InvitePage() {
  const { code = "" } = useParams();
  const { status } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const accepting = useRef<Promise<Server> | null>(null);

  useEffect(() => {
    if (status !== "authenticated") return;
    let active = true;
    // La misma promesa sirve al doble efecto de StrictMode: la invitación se acepta una sola vez.
    accepting.current ??= invitesApi.accept(code);
    accepting.current.then(
      (server) => active && void navigate(`/servers/${server.id}`, { replace: true }),
      (e: unknown) => active && setError(e instanceof ApiError && e.status === 403 ? BANNED_INVITE_TEXT : errorText(e)),
    );
    return () => {
      active = false;
    };
  }, [status, code, navigate]);

  if (status === "loading") return <Splash />;
  if (status === "anonymous") {
    return (
      <RegisterForm
        initialCode={code}
        title={INVITE_TITLE}
        subtitle="Crea tu cuenta para unirte. Si ya tienes una, inicia sesión."
        loginState={{ from: `/invite/${encodeURIComponent(code)}` }}
      />
    );
  }
  if (error) {
    return (
      <AuthLayout title={INVITE_TITLE} subtitle="No se ha podido usar esta invitación.">
        <Alert message={error} />
        <Link to="/">Volver al inicio</Link>
      </AuthLayout>
    );
  }
  return <Splash />;
}
