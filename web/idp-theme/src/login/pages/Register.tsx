import { Field } from "../../../../src/components/Field";
import { PasswordField } from "../../../../src/components/PasswordField";
import { fieldError } from "../text";
import { useNewPassword } from "./newPassword";
import type { Props } from "./types";

export default function Register({ kcContext, i18n, Template, classes }: Props<"register.ftl">) {
  const { url, messagesPerField, profile } = kcContext;
  const { password, setPassword, confirm, setConfirm, invalid, onSubmit } = useNewPassword();
  const attribute = (name: string) => profile.attributesByName[name]?.value ?? "";

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      classes={classes}
      doUseDefaultCss={false}
      headerNode="Crear cuenta"
      displayMessage={messagesPerField.existsError("global")}
      displayInfo
      infoNode={
        <p className="auth-switch">
          ¿Ya tienes cuenta? <a href={url.loginUrl}>Inicia sesión</a>
        </p>
      }
    >
      <form id="kc-register-form" action={url.registrationAction} method="post" onSubmit={onSubmit} noValidate>
        <Field label="Correo electrónico" name="email" type="email" autoComplete="email" defaultValue={attribute("email")} error={fieldError(messagesPerField, "email")} />
        <Field label="Nombre visible" name="displayName" autoComplete="nickname" maxLength={32} defaultValue={attribute("displayName")} error={fieldError(messagesPerField, "displayName")} />
        <PasswordField label="Contraseña" name="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={invalid.password ?? fieldError(messagesPerField, "password")} />
        <Field label="Repite la contraseña" name="password-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={invalid.confirm ?? fieldError(messagesPerField, "password-confirm")} />
        <button type="submit">Crear cuenta</button>
      </form>
    </Template>
  );
}
