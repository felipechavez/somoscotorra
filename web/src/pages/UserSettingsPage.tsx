import { Link, NavLink, Outlet } from "react-router-dom";
import { useReturnedResult } from "../account/useReturnedResult";
import { useAuth } from "../auth/AuthContext";
import { reauthResultText } from "../auth/oidc";
import { Alert } from "../components/Alert";
import { isDesktop } from "../desktop";

const SECTIONS = [
  { to: "account", label: "Mi cuenta", desktopOnly: false, oidcOnly: false },
  { to: "security", label: "Seguridad", desktopOnly: false, oidcOnly: true },
  { to: "voice", label: "Voz y audio", desktopOnly: false, oidcOnly: false },
  { to: "desktop", label: "Escritorio", desktopOnly: true, oidcOnly: false },
  { to: "notifications", label: "Notificaciones", desktopOnly: false, oidcOnly: false },
  { to: "sessions", label: "Sesiones", desktopOnly: false, oidcOnly: false },
  { to: "danger", label: "Zona de peligro", desktopOnly: false, oidcOnly: false },
];

/** Configuración de usuario: menú de secciones y la sección activa (subrutas de /settings). */
export function UserSettingsPage() {
  const desktop = isDesktop();
  // La sección de seguridad (verificación en dos pasos) solo existe con Keycloak.
  const oidc = useAuth().mode === "oidc";
  // Si Keycloak no completó una reautenticación o una acción de cuenta, la API vuelve aquí con `?reauth=error`.
  const reauthError = useReturnedResult("reauth", reauthResultText);
  return (
    <main className="settings user-settings">
      <header>
        <Link to="/" className="link">Volver al inicio</Link>
        <h1>Configuración de usuario</h1>
      </header>
      <div className="user-settings-body">
        <nav aria-label="Secciones de configuración" className="user-settings-nav">
          <ul>
            {SECTIONS.filter((s) => (desktop || !s.desktopOnly) && (oidc || !s.oidcOnly)).map((s) => (
              <li key={s.to}><NavLink to={s.to}>{s.label}</NavLink></li>
            ))}
          </ul>
        </nav>
        <div className="user-settings-content">
          <Alert message={reauthError} />
          <Outlet />
        </div>
      </div>
    </main>
  );
}
