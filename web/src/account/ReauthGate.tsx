import type { ReactNode } from "react";
import { goTo, startUrl } from "../auth/oidc";
import type { RecentAuth } from "./recentAuth";

/** Lleva a Keycloak a confirmar la identidad (contraseña y segundo factor) y vuelve a `returnTo`. */
export function ReauthButton({ returnTo }: { returnTo: string }) {
  return (
    <button type="button" className="secondary" onClick={() => goTo(startUrl({ purpose: "reauth", returnTo }))}>
      Confirmar identidad
    </button>
  );
}

interface ReauthGateProps {
  gate: RecentAuth;
  returnTo: string;
  /** Lo que se muestra con la identidad confirmada (el botón que envía). */
  children: ReactNode;
}

/**
 * Con la reautenticación vigente muestra a sus hijos; si no, el aviso y «Confirmar identidad» en su lugar, de modo que
 * no hay botón que envíe. Nada se guarda en el navegador: al volver hay que escribir de nuevo lo que se estaba haciendo.
 */
export function ReauthGate({ gate, returnTo, children }: ReauthGateProps) {
  if (gate.recent) return <>{children}</>;
  return (
    <div className="reauth-gate">
      <p className="hint">Por seguridad, confirma tu identidad con tu contraseña y tu segundo factor para continuar.</p>
      <ReauthButton returnTo={returnTo} />
    </div>
  );
}
