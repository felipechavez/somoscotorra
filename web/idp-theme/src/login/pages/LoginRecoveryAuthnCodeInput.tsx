import { Field } from "../../../../src/components/Field";
import { fieldError } from "../text";
import type { Props } from "./types";

export default function LoginRecoveryAuthnCodeInput({ kcContext, i18n, Template, classes }: Props<"login-recovery-authn-code-input.ftl">) {
  const { url, messagesPerField, recoveryAuthnCodesInputBean } = kcContext;
  const error = fieldError(messagesPerField, "recoveryCodeInput");

  return (
    <Template kcContext={kcContext} i18n={i18n} classes={classes} doUseDefaultCss={false} headerNode="Usa un código de recuperación." displayMessage={error === undefined}>
      <form id="kc-recovery-code-login-form" action={url.loginAction} method="post" noValidate>
        <Field label={`Código de recuperación número ${recoveryAuthnCodesInputBean.codeNumber}`} name="recoveryCodeInput" autoComplete="one-time-code" autoFocus error={error} />
        <button id="kc-login" type="submit">Entrar</button>
      </form>
    </Template>
  );
}
