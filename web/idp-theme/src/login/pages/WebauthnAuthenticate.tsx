import { useScript } from "keycloakify/login/pages/WebauthnAuthenticate.useScript";
import type { Props } from "./types";

const BUTTON_ID = "authenticateWebAuthnButton";
const FIELDS = ["clientDataJSON", "authenticatorData", "signature", "credentialId", "userHandle", "error"];

/** Como el alta: el script de Keycloak (`webauthnAuthenticate.js`) rellena y envía `#webauth`. */
export default function WebauthnAuthenticate({ kcContext, i18n, Template, classes }: Props<"webauthn-authenticate.ftl">) {
  const { url, authenticators, shouldDisplayAuthenticators } = kcContext;
  useScript({ authButtonId: BUTTON_ID, kcContext, i18n });

  return (
    <Template kcContext={kcContext} i18n={i18n} classes={classes} doUseDefaultCss={false} headerNode="Usa tu passkey.">
      <form id="webauth" action={url.loginAction} method="post">
        {FIELDS.map((name) => <input key={name} type="hidden" id={name} name={name} />)}
      </form>
      {authenticators && (
        <form id="authn_select">
          {authenticators.authenticators.map((authenticator) => (
            <input key={authenticator.credentialId} type="hidden" name="authn_use_chk" value={authenticator.credentialId} />
          ))}
        </form>
      )}
      {shouldDisplayAuthenticators && (
        <ul className="kc-steps">
          {authenticators.authenticators.map((authenticator) => (
            <li key={authenticator.credentialId}>{i18n.advancedMsg(authenticator.label)}</li>
          ))}
        </ul>
      )}
      <input type="submit" id={BUTTON_ID} value="Usar passkey" autoFocus />
    </Template>
  );
}
