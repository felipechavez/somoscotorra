import { useScript } from "keycloakify/login/pages/WebauthnRegister.useScript";
import { CancelAction } from "./CancelAction";
import type { Props } from "./types";

const BUTTON_ID = "registerWebAuthn";
const FIELDS = ["clientDataJSON", "attestationObject", "publicKeyCredentialId", "authenticatorLabel", "transports", "authenticatorAttachment", "error"];

/** El diálogo del navegador lo abre el script de Keycloak (`webauthnRegister.js`), que rellena y envía `#register`. */
export default function WebauthnRegister({ kcContext, i18n, Template, classes }: Props<"webauthn-register.ftl">) {
  const { url, isSetRetry, isAppInitiatedAction } = kcContext;
  useScript({ authButtonId: BUTTON_ID, kcContext, i18n });

  return (
    <Template kcContext={kcContext} i18n={i18n} classes={classes} doUseDefaultCss={false} headerNode="Añade una passkey.">
      <p>Confirma con tu huella, tu cara, el PIN del equipo o una llave de seguridad. Si aquí no funciona, hazlo desde el navegador o sigue usando la app de autenticación.</p>
      <form id="register" action={url.loginAction} method="post">
        {FIELDS.map((name) => <input key={name} type="hidden" id={name} name={name} />)}
      </form>
      <input type="submit" id={BUTTON_ID} value="Crear passkey" />
      {!isSetRetry && isAppInitiatedAction && (
        <form action={url.loginAction} method="post">
          <CancelAction show />
        </form>
      )}
    </Template>
  );
}
