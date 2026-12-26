import type { ReactNode } from "react";
import { version } from "../../package.json";
import { SendIcon, SpeakerIcon } from "./icons";

interface AuthLayoutProps {
  /** El tema de Keycloak pasa aquí los encabezados de sus páginas por defecto, que son nodos. */
  title: ReactNode;
  subtitle?: string;
  children: ReactNode;
  /** Enlaces bajo el formulario (p. ej. «¿No tienes cuenta?»). */
  footer?: ReactNode;
}

// Este componente lo comparte el tema de Keycloak: sin router, sin API, sin contexto de autenticación y sin estilos en línea (CSP).

/** Marco de las pantallas de acceso: columna del formulario y panel decorativo. */
export function AuthLayout({ title, subtitle, children, footer }: AuthLayoutProps) {
  return (
    <div className="auth-layout">
      <main className="auth-main">
        <div className="auth-brand">
          <img className="auth-logo" src="/images/cotorra-isotipo-128.png" alt="" />
          <span>Cotorra</span>
        </div>
        <div className="auth-form">
          <header>
            <h1 className="auth-title">{title}</h1>
            {subtitle && <p className="auth-subtitle">{subtitle}</p>}
          </header>
          {children}
          {footer}
        </div>
        <p className="auth-footer">© {new Date().getFullYear()} Cotorra<span> · v{version}</span></p>
      </main>
      <AuthPreview />
    </div>
  );
}

const PEOPLE = [
  { name: "Lucía", label: "Lucía" },
  { name: "Mateo", label: "Mateo" },
  { name: "Vale", label: "Vale" },
  { name: "Dani", label: "Dani (tú)" },
];

const MESSAGES = [
  { author: "Mateo", time: "21:04", text: "¿Alguien se apunta al partido del sábado?" },
  { author: "Vale", time: "21:05", text: "Yo voy. Me uno a la sala y lo hablamos" },
];

/**
 * Vista previa ficticia de una sala de voz y un canal de texto, con las clases de las vistas reales (`VoiceParticipants`,
 * `MessageItem`, `Composer`). Solo decoración, sin elementos interactivos: se anima con CSS.
 */
function AuthPreview() {
  return (
    <aside className="auth-preview" aria-hidden="true">
      <p className="auth-preview-headline">Habla, escribe, quédate.</p>
      <div className="auth-preview-cards">
        <div className="voice-room joined">
          <div className="voice-room-head">
            <SpeakerIcon className="voice-room-icon" />
            <span className="voice-room-name">Sala de estar</span>
            <span className="voice-room-count">{PEOPLE.length}</span>
          </div>
          <ul className="voice-participants">
            {PEOPLE.map((person) => (
              <li key={person.name} className="auth-person">
                <span className="avatar small">{person.name[0]}</span>
                <span className="voice-who">
                  <span className="voice-name">{person.label}</span>
                  <span className="voice-state auth-state">
                    <span className="auth-state-idle">conectado</span>
                    <span className="auth-state-talking">hablando</span>
                  </span>
                </span>
                <span className="speaking-bars">
                  <span /><span /><span /><span />
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="auth-chat">
          <p className="content-title">
            <span className="content-hash">#</span>planes-del-finde
          </p>
          <ul>
            {MESSAGES.map((message) => (
              <li key={message.time} className="message">
                <span className="message-avatar">{message.author[0]}</span>
                <div className="message-main">
                  <div className="message-head">
                    <span className="message-author">{message.author}</span>
                    <time>{message.time}</time>
                  </div>
                  <p className="message-text">{message.text}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="composer-row">
            <span className="attach">+</span>
            <span className="auth-composer-text">Escribe en #planes-del-finde</span>
            <span className="send">
              <SendIcon />
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}
