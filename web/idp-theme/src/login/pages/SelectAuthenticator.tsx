import type { Props } from "./types";

export default function SelectAuthenticator({ kcContext, i18n, Template, classes }: Props<"select-authenticator.ftl">) {
  const { url, auth } = kcContext;
  return (
    <Template kcContext={kcContext} i18n={i18n} classes={classes} doUseDefaultCss={false} headerNode="Elige cómo confirmar que eres tú.">
      <form id="kc-select-credential-form" className="kc-options" action={url.loginAction} method="post">
        {auth.authenticationSelections.map((selection) => (
          <button key={selection.authExecId} type="submit" className="secondary" name="authenticationExecution" value={selection.authExecId}>
            <span>{i18n.advancedMsg(selection.displayName)}</span>
            <small>{i18n.advancedMsg(selection.helpText)}</small>
          </button>
        ))}
      </form>
    </Template>
  );
}
