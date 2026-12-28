import { useState } from "react";
import { Field } from "../../../../src/components/Field";
import { fieldError } from "../text";
import type { Props } from "./types";

export default function LoginResetPassword({ kcContext, i18n, Template, classes }: Props<"login-reset-password.ftl">) {
  const { url, auth, messagesPerField } = kcContext;
  const [busy, setBusy] = useState(false);
  const error = fieldError(messagesPerField, "username");

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      classes={classes}
      doUseDefaultCss={false}
      headerNode="Recupera tu contraseña."
      displayMessage={error === undefined}
    >
      {/* El botón se desactiva al enviar: cada envío repetido manda otro correo. */}
      <form id="kc-reset-password-form" action={url.loginAction} method="post" onSubmit={() => setBusy(true)} noValidate>
        <Field
          label="Correo electrónico"
          name="username"
          type="email"
          autoComplete="username"
          autoFocus
          defaultValue={auth.attemptedUsername ?? ""}
          error={error}
        />
        <button type="submit" disabled={busy}>{busy ? "Enviando…" : "Enviar enlace"}</button>
      </form>
      <p className="auth-switch">
        <a href={url.loginUrl}>Volver</a>
      </p>
    </Template>
  );
}
