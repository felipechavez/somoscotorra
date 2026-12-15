import { useState } from "react";
import { Field } from "../../../../src/components/Field";
import { PasswordInput } from "../../../../src/components/PasswordInput";
import { fieldError } from "../text";
import type { Props } from "./types";

export default function Login({ kcContext, i18n, Template, classes }: Props<"login.ftl">) {
  const { url, messagesPerField, login, usernameHidden, auth, realm, registrationDisabled } = kcContext;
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
      displayInfo={realm.registrationAllowed && !registrationDisabled && !usernameHidden}
      infoNode={
        <p className="auth-switch">
          {/* El registro de la app pide la invitación antes de volver a Keycloak (D-32). */}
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
        <input type="hidden" name="credentialId" value={auth.selectedCredential ?? ""} />
        <button type="submit" disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
      </form>
    </Template>
  );
}
