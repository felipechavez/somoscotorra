import { useState } from "react";
import { Field } from "../../../../src/components/Field";
import { PasswordInput } from "../../../../src/components/PasswordInput";
import { fieldError } from "../text";
import type { Props } from "./types";

export default function Login({ kcContext, i18n, Template, classes }: Props<"login.ftl">) {
  const { url, realm, messagesPerField, login, usernameHidden, auth } = kcContext;
  const [busy, setBusy] = useState(false);
  // Keycloak no dice cuál de los dos falla: el mensaje va en la contraseña y los dos quedan marcados.
  const error = fieldError(messagesPerField, "password") ?? fieldError(messagesPerField, "username");

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      classes={classes}
      doUseDefaultCss={false}
      headerNode="Iniciar sesión"
      displayMessage={error === undefined}
      // El registro de Keycloak está cerrado (RF-29): el enlace lleva al de la app, que valida la invitación y crea la cuenta.
      displayInfo={!usernameHidden}
      infoNode={
        <p className="auth-switch">
          {/* El registro de la app pide la invitación y crea la cuenta; Keycloak ya no registra (D-32, RF-29). */}
          ¿No tienes cuenta? <a href="/register">Regístrate</a>
        </p>
      }
    >
      <form action={url.loginAction} method="post" onSubmit={() => setBusy(true)} noValidate>
        {!usernameHidden && (
          <Field
            label="Correo electrónico"
            name="username"
            type="email"
            autoComplete="username"
            autoFocus
            defaultValue={login.username ?? ""}
            aria-invalid={error ? true : undefined}
          />
        )}
        <PasswordInput label="Contraseña" name="password" autoComplete="current-password" autoFocus={usernameHidden === true} error={error} />
        {/* Al reautenticar ya hay sesión y la app ofrece «Cambiar contraseña». */}
        {realm.resetPasswordAllowed && !usernameHidden && (
          <p className="kc-forgot">
            <a href={url.loginResetCredentialsUrl}>¿La olvidaste?</a>
          </p>
        )}
        <input type="hidden" name="credentialId" value={auth.selectedCredential ?? ""} />
        <button type="submit" disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
      </form>
    </Template>
  );
}
