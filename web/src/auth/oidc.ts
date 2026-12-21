/** Acciones de Keycloak que la API traduce a `kc_action` (`/api/auth/oidc/start?action=`). */
export type OidcAction = "update_password" | "configure_totp" | "webauthn_register" | "recovery_codes";

export interface StartOptions {
  /** Ruta relativa a la que vuelve la API tras el flujo; si no es segura, la API usa `/`. */
  returnTo?: string | undefined;
  intent?: "login" | "register" | undefined;
  /** Código de invitación: la API lo comprueba sin consumirlo y lo gasta al crear el perfil. */
  invite?: string | undefined;
  /** `reauth` vuelve a pedir contraseña y segundo factor (`max_age=0`). */
  purpose?: "reauth" | undefined;
  action?: OidcAction | undefined;
  /** Correo con el que se rellena la pantalla de Keycloak (`login_hint`): solo ahorra escribirlo tras crear la cuenta. */
  loginHint?: string | undefined;
}

/** URL de inicio del flujo OIDC. Se abre con navegación de página completa: la API responde con una redirección. */
export function startUrl({ returnTo, intent, invite, purpose, action, loginHint }: StartOptions = {}): string {
  const query = new URLSearchParams();
  if (returnTo) query.set("returnTo", returnTo);
  if (intent) query.set("intent", intent);
  if (invite) query.set("invite", invite);
  if (purpose) query.set("purpose", purpose);
  if (action) query.set("action", action);
  if (loginHint) query.set("login_hint", loginHint);
  const text = query.toString();
  return text ? `/api/auth/oidc/start?${text}` : "/api/auth/oidc/start";
}

/** Navega a otra página completa (fuera de la SPA). Aparte para poder sustituirla en las pruebas. */
export function goTo(url: string): void {
  window.location.assign(url);
}

const GENERIC_ERROR = "No se ha podido iniciar sesión. Inténtalo de nuevo.";

const ERRORS: Record<string, string> = {
  invite_required: "Para crear tu cuenta necesitas una invitación. Introduce tu código de invitación.",
  invite_invalid: "Esta invitación no es válida, ha caducado o ya se ha usado.",
  account_conflict: "Ya existe una cuenta con ese correo en Cotorra. Pide ayuda a quien administra la comunidad.",
  account_unavailable: "Esta cuenta no está disponible.",
  oidc: "No se ha podido completar el inicio de sesión. Inténtalo de nuevo.",
  session: "Tu sesión ha caducado. Vuelve a entrar.",
  mfa_required: "Hace falta un segundo factor para entrar. Inténtalo de nuevo y completa la verificación.",
};

/** Texto del `?error=` de `/login` y `/register`; null si no hay error. Un código desconocido da un texto genérico. */
export function errorText(code: string | null): string | null {
  if (!code) return null;
  return Object.hasOwn(ERRORS, code) ? ERRORS[code]! : GENERIC_ERROR;
}

/** Qué hacer tras volver de `?mfa=`. */
export function mfaResultText(code: string | null): { text: string; error: boolean } | null {
  switch (code) {
    case "done": return { text: "Listo: el cambio en tu verificación en dos pasos está guardado.", error: false };
    case "cancelled": return { text: "Has cancelado el cambio. No se ha modificado nada.", error: false };
    case "error": return { text: "No se ha podido completar el cambio. Inténtalo de nuevo.", error: true };
    default: return null;
  }
}

/** Qué decir tras volver de `?password=`. */
export function passwordResultText(code: string | null): { text: string; error: boolean } | null {
  switch (code) {
    case "changed": return { text: "Contraseña cambiada. Se han cerrado tus otras sesiones.", error: false };
    case "cancelled": return { text: "Has cancelado el cambio de contraseña. No se ha modificado nada.", error: false };
    case "error": return { text: "No se ha podido cambiar la contraseña. Inténtalo de nuevo.", error: true };
    default: return null;
  }
}

/** Qué decir tras volver de `?reauth=` (la API lo pone cuando la reautenticación o la acción de cuenta no se completó). */
export function reauthResultText(code: string | null): string | null {
  return code === "error" ? "No se ha podido confirmar tu identidad. No se ha cambiado nada: inténtalo de nuevo." : null;
}
