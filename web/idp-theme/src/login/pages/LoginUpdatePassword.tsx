import { Field } from "../../../../src/components/Field";
import { PasswordField } from "../../../../src/components/PasswordField";
import { fieldError } from "../text";
import { CancelAction } from "./CancelAction";
import { useNewPassword } from "./newPassword";
import type { Props } from "./types";

export default function LoginUpdatePassword({ kcContext, i18n, Template, classes }: Props<"login-update-password.ftl">) {
  const { url, messagesPerField, isAppInitiatedAction } = kcContext;
  const { password, setPassword, confirm, setConfirm, invalid, onSubmit } = useNewPassword();
  const serverError = fieldError(messagesPerField, "password");
  const confirmError = fieldError(messagesPerField, "password-confirm");

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      classes={classes}
      doUseDefaultCss={false}
      headerNode="Cambiar contraseña"
      displayMessage={serverError === undefined && confirmError === undefined}
    >
      <form id="kc-passwd-update-form" action={url.loginAction} method="post" onSubmit={onSubmit} noValidate>
        <PasswordField label="Contraseña nueva" name="password-new" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} error={invalid.password ?? serverError} />
        <Field label="Repite la contraseña nueva" name="password-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={invalid.confirm ?? confirmError} />
        <button type="submit">Guardar contraseña</button>
        <CancelAction show={isAppInitiatedAction} />
      </form>
    </Template>
  );
}
