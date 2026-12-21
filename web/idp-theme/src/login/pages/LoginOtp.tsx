import { useState } from "react";
import { Field } from "../../../../src/components/Field";
import { fieldError } from "../text";
import type { Props } from "./types";

export default function LoginOtp({ kcContext, i18n, Template, classes }: Props<"login-otp.ftl">) {
  const { url, messagesPerField, otpLogin } = kcContext;
  const [busy, setBusy] = useState(false);
  const error = fieldError(messagesPerField, "totp");

  return (
    <Template kcContext={kcContext} i18n={i18n} classes={classes} doUseDefaultCss={false} headerNode="Confirma que eres tú." displayMessage={error === undefined}>
      <form id="kc-otp-login-form" action={url.loginAction} method="post" onSubmit={() => setBusy(true)} noValidate>
        {otpLogin.userOtpCredentials.length > 1 && (
          <fieldset className="kc-choices">
            <legend>Dispositivo</legend>
            {otpLogin.userOtpCredentials.map((credential) => (
              <label key={credential.id}>
                <input type="radio" name="selectedCredentialId" value={credential.id} defaultChecked={credential.id === otpLogin.selectedCredentialId} />
                {credential.userLabel}
              </label>
            ))}
          </fieldset>
        )}
        <Field label="Código de tu app de autenticación" name="otp" autoComplete="one-time-code" inputMode="numeric" autoFocus error={error} />
        <button id="kc-login" type="submit" disabled={busy}>Entrar</button>
      </form>
    </Template>
  );
}
