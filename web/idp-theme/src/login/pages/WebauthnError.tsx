import { CancelAction } from "./CancelAction";
import type { Props } from "./types";

export default function WebauthnError({ kcContext, i18n, Template, classes }: Props<"webauthn-error.ftl">) {
  const { url, execution, isAppInitiatedAction } = kcContext;
  return (
    <Template kcContext={kcContext} i18n={i18n} classes={classes} doUseDefaultCss={false} headerNode="No se ha podido usar la passkey.">
      <form action={url.loginAction} method="post">
        <input type="hidden" name="authenticationExecution" value={execution} />
        <input type="hidden" name="isSetRetry" value="retry" />
        <button id="kc-try-again" type="submit">Reintentar</button>
      </form>
      {isAppInitiatedAction && (
        <form action={url.loginAction} method="post">
          <CancelAction show />
        </form>
      )}
    </Template>
  );
}
