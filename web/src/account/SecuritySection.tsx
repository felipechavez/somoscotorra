import { useState } from "react";
import { Navigate } from "react-router-dom";
import { accountApi } from "../api/client";
import { refreshSession } from "../api/session";
import type { MfaMethod } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { goTo, mfaResultText, startUrl, type OidcAction } from "../auth/oidc";
import { Alert } from "../components/Alert";
import { ConfirmDialog } from "../components/Dialogs";
import { isDesktop } from "../desktop";
import { errorText, useLoad } from "../hooks";
import { isReauthRequired, useRecentAuth } from "./recentAuth";
import { ReauthButton } from "./ReauthGate";
import { useReturnedResult } from "./useReturnedResult";

const SECURITY_PATH = "/settings/security";

const TYPE_NAME: Record<MfaMethod["type"], string> = {
  totp: "App de autenticación",
  passkey: "Passkey",
  "recovery-codes": "Códigos de recuperación",
};

/** Nombre elegido por quien lo añadió; no se repite el nombre del tipo (los códigos se llaman igual). */
const shownLabel = (method: MfaMethod) => (method.label && method.label !== TYPE_NAME[method.type] ? method.label : null);
const fullName = (method: MfaMethod) => [TYPE_NAME[method.type], shownLabel(method)].filter(Boolean).join(" ");

const isSecondFactor = (method: MfaMethod) => method.type !== "recovery-codes";

function details(method: MfaMethod): string {
  const parts: string[] = [];
  if (method.createdAt) parts.push(`Añadido el ${new Date(method.createdAt).toLocaleDateString("es")}`);
  if (method.type === "recovery-codes" && typeof method.remaining === "number") {
    parts.push(method.remaining === 1 ? "Queda 1 código" : `Quedan ${method.remaining} códigos`);
  }
  return parts.join(" · ");
}

const start = (action: OidcAction) => () => goTo(startUrl({ action, returnTo: SECURITY_PATH }));

/** Verificación en dos pasos: métodos, altas y bajas. Solo existe en modo `oidc`: en los demás, vuelve a Mi cuenta. */
export function SecuritySection() {
  const { mode } = useAuth();
  if (mode === "loading") return <p className="splash" role="status">Cargando…</p>;
  if (mode !== "oidc") return <Navigate to="/settings/account" replace />;
  return <SecurityContent />;
}

function SecurityContent() {
  const gate = useRecentAuth();
  const result = useReturnedResult("mfa", mfaResultText);
  const methods = useLoad(() => accountApi.mfa(), "mfa");
  const [removing, setRemoving] = useState<MfaMethod | null>(null);
  const desktop = isDesktop();

  const list = methods.data ?? [];
  // La API no deja quitar el último segundo factor (409). Aquí se evita ofrecerlo; manda la API.
  const onlyFactor = list.filter(isSecondFactor).length <= 1;

  async function remove(method: MfaMethod) {
    try {
      await accountApi.deleteMfa(method.id);
    } catch (e) {
      if (isReauthRequired(e)) gate.expire();
      throw e;
    }
    // La API rota el sello de seguridad: se renueva el token de esta sesión (la que se conserva) antes de recargar la lista.
    await refreshSession().catch(() => undefined);
    methods.reload();
  }

  return (
    <section aria-labelledby="security-title">
      <h2 id="security-title">Seguridad</h2>
      <p>
        Para entrar necesitas tu contraseña y un segundo factor: una app de autenticación o una passkey. Los códigos de
        recuperación sirven para entrar si pierdes el móvil, pero no cuentan como segundo factor.
      </p>
      {result?.error ? <Alert message={result.text} /> : result && <p className="hint" role="status">{result.text}</p>}

      {methods.loading && <p className="hint" role="status">Cargando tus métodos…</p>}
      {methods.error && (
        <>
          <Alert message={errorText(methods.error)} />
          <button type="button" className="secondary" onClick={methods.reload}>Reintentar</button>
        </>
      )}
      {methods.data && (
        <>
          {list.length > 0 && !gate.recent && (
            <div className="reauth-gate">
              <p className="hint">Para quitar un método, confirma antes tu identidad con tu contraseña y tu segundo factor.</p>
              <ReauthButton returnTo={SECURITY_PATH} />
            </div>
          )}
          <ul className="mfa-methods" aria-label="Métodos de verificación">
            {list.map((method) => {
              const blocked = isSecondFactor(method) && onlyFactor;
              const noteId = `mfa-only-${method.id}`;
              return (
                <li key={method.id}>
                  <div>
                    <strong>{TYPE_NAME[method.type]}</strong>
                    {shownLabel(method) && <span> · {shownLabel(method)}</span>}
                    <p className="hint">{details(method)}</p>
                    {blocked && <p className="hint" id={noteId}>Es tu único segundo factor: añade otro antes de quitarlo.</p>}
                  </div>
                  {gate.recent && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={blocked}
                      aria-describedby={blocked ? noteId : undefined}
                      aria-label={`Quitar ${fullName(method)}`}
                      onClick={() => setRemoving(method)}
                    >
                      Quitar
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      <div className="actions inline mfa-actions">
        <button type="button" onClick={start("configure_totp")}>Añadir app de autenticación</button>
        {!desktop && <button type="button" onClick={start("webauthn_register")}>Añadir passkey</button>}
        <button type="button" className="secondary" onClick={start("recovery_codes")}>Regenerar códigos de recuperación</button>
      </div>
      {desktop && (
        <p className="hint">
          Las passkeys todavía no se pueden añadir desde la app de escritorio: hazlo desde el navegador.
        </p>
      )}

      {removing && (
        <ConfirmDialog
          title="Quitar método"
          message={`Vas a quitar «${fullName(removing)}». Se cerrarán tus otras sesiones.`}
          confirmLabel="Quitar"
          describeError={(e) => (isReauthRequired(e) ? "Confirma tu identidad para quitar este método." : errorText(e))}
          onConfirm={() => remove(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  );
}
