import { Field } from "../../../../src/components/Field";
import { fieldError } from "../text";
import { CancelAction } from "./CancelAction";
import type { Props } from "./types";

export default function LoginConfigTotp({ kcContext, i18n, Template, classes }: Props<"login-config-totp.ftl">) {
  const { url, messagesPerField, totp, mode, isAppInitiatedAction } = kcContext;
  const codeError = fieldError(messagesPerField, "totp");
  const labelError = fieldError(messagesPerField, "userLabel");

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      classes={classes}
      doUseDefaultCss={false}
      headerNode="Protege tu cuenta."
      displayMessage={codeError === undefined && labelError === undefined}
    >
      <ol className="kc-steps">
        <li>Instala una app de autenticación en tu móvil (por ejemplo, FreeOTP, Google Authenticator o Microsoft Authenticator).</li>
        {mode === "manual" ? (
          <li>
            Añade una cuenta en la app e introduce esta clave: <code id="kc-totp-secret-key">{totp.totpSecretEncoded}</code>
            <p className="hint">
              Basada en tiempo, {totp.policy.digits} dígitos, algoritmo {totp.policy.getAlgorithmKey()}
              {totp.policy.type === "totp" ? `, cada ${totp.policy.period} s` : ""}.
            </p>
            <a id="mode-barcode" href={totp.qrUrl}>Prefiero escanear el código QR</a>
          </li>
        ) : (
          <li>
            Escanea este código QR con la app.
            <img className="kc-qr" src={`data:image/png;base64, ${totp.totpSecretQrCode}`} alt="Código QR para la app de autenticación" />
            <a id="mode-manual" href={totp.manualUrl}>No puedo escanearlo</a>
          </li>
        )}
        <li>Escribe el código que muestra la app.</li>
      </ol>
      <form id="kc-totp-settings-form" action={url.loginAction} method="post" noValidate>
        <Field label="Código de la app" name="totp" autoComplete="one-time-code" inputMode="numeric" error={codeError} />
        <Field
          label={totp.otpCredentials.length > 0 ? "Nombre del dispositivo" : "Nombre del dispositivo (opcional)"}
          name="userLabel"
          autoComplete="off"
          error={labelError}
        />
        <input type="hidden" name="totpSecret" value={totp.totpSecret} />
        {mode && <input type="hidden" name="mode" value={mode} />}
        <button id="saveTOTPBtn" type="submit">Activar</button>
        <CancelAction show={isAppInitiatedAction} />
      </form>
    </Template>
  );
}
