import { useEffect } from "react";
import type { TemplateProps } from "keycloakify/login/TemplateProps";
import { useInitialize } from "keycloakify/login/Template.useInitialize";
import { AuthLayout } from "../../../src/components/AuthLayout";
import type { I18n } from "./i18n";
import type { KcContext } from "./KcContext";
import { plainText } from "./text";

/** Aviso según el tipo de mensaje de Keycloak; `info` y `warning` van como texto de ayuda. */
const MESSAGE_CLASS: Partial<Record<string, string>> = { error: "alert", success: "kc-notice" };

/** Titular y subtítulo de las pantallas que también tiene la app. El resto usa el encabezado de la página. */
const HEADINGS: Partial<Record<KcContext["pageId"], { title: string; subtitle: string }>> = {
  "login.ftl": { title: "Vuelve a la conversación.", subtitle: "Tus canales siguen hablando. Entra para ponerte al día." },
  "login-reset-password.ftl": { title: "Recupera tu contraseña.", subtitle: "Escribe tu correo para recibir un enlace." },
  "register.ftl": { title: "Únete a la conversación.", subtitle: "Crea tu cuenta y entra con tu comunidad." },
  "login-update-password.ftl": { title: "Elige una contraseña nueva.", subtitle: "La usarás la próxima vez que entres." },
};

export default function Template(props: TemplateProps<KcContext, I18n>) {
  const { kcContext, doUseDefaultCss, displayMessage = true, displayInfo = false, headerNode, infoNode, children } = props;
  const { message, isAppInitiatedAction, pageId, auth, url } = kcContext;
  const { isReadyToRender } = useInitialize({ kcContext, doUseDefaultCss });

  useEffect(() => {
    document.title = "Cotorra";
  }, []);

  if (!isReadyToRender) return null;

  const heading = HEADINGS[pageId];
  return (
    <AuthLayout title={heading?.title ?? headerNode} {...(heading ? { subtitle: heading.subtitle } : {})}>
      {auth?.showUsername && !auth.showResetCredentials && (
        <p className="auth-switch">
          {auth.attemptedUsername} · <a id="reset-login" href={url.loginRestartFlowUrl}>Usar otra cuenta</a>
        </p>
      )}
      {displayMessage && message !== undefined && (message.type !== "warning" || !isAppInitiatedAction) && (
        <p className={MESSAGE_CLASS[message.type] ?? "hint"} role={message.type === "error" ? "alert" : "status"}>
          {plainText(message.summary)}
        </p>
      )}
      {children}
      {auth?.showTryAnotherWayLink && (
        <form action={url.loginAction} method="post" className="auth-switch">
          <button type="submit" id="try-another-way" name="tryAnotherWay" value="on" className="link">
            Probar de otra forma
          </button>
        </form>
      )}
      {displayInfo && infoNode}
    </AuthLayout>
  );
}
