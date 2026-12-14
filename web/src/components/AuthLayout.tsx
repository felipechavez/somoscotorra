import type { ReactNode } from "react";

interface AuthLayoutProps {
  title: string;
  subtitle: string;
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
            <p className="auth-subtitle">{subtitle}</p>
          </header>
          {children}
          {footer}
        </div>
        <p className="auth-footer">© {new Date().getFullYear()} Cotorra</p>
      </main>
      <AuthPreview />
    </div>
  );
}

const PEOPLE = ["Lucía", "Mateo", "Vale", "Tú"];

const MESSAGES = [
  { author: "Mateo", tone: 2, time: "21:04", text: "¿Alguien se apunta al partido del sábado?" },
  { author: "Vale", tone: 3, time: "21:05", text: "Yo voy. Me uno a la sala y lo hablamos" },
];

/** Vista previa ficticia de una sala de voz y un canal. Solo decoración: se anima con CSS. */
function AuthPreview() {
  return (
    <aside className="auth-preview" aria-hidden="true">
      <p className="auth-preview-headline">Habla, escribe, quédate.</p>
      <div className="auth-preview-cards">
        <div className="auth-preview-card">
          <div className="auth-room-head">
            <span className="auth-room-dot" />
            <span className="auth-room-name">Sala de estar</span>
            <span className="auth-room-kind">VOZ</span>
            <span className="auth-room-timer">23:14</span>
          </div>
          <div className="auth-people">
            {PEOPLE.map((name, index) => (
              <div key={name} className="auth-person">
                <span className="auth-avatar" data-tone={index + 1}>{name[0]}</span>
                <span className="auth-person-name">{name}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="auth-preview-card">
          <p className="auth-channel"># planes-del-finde</p>
          {MESSAGES.map((message) => (
            <div key={message.time} className="auth-message">
              <span className="auth-avatar small" data-tone={message.tone}>{message.author[0]}</span>
              <div>
                <p className="auth-message-author">
                  {message.author} <span>{message.time}</span>
                </p>
                <p className="auth-message-text">{message.text}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
