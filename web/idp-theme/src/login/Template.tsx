import { useEffect } from "react";
import { kcSanitize } from "keycloakify/lib/kcSanitize";
import type { I18n } from "keycloakify/login/i18n";
import type { KcContext } from "keycloakify/login/KcContext";
import { useInitialize } from "keycloakify/login/Template.useInitialize";
import type { TemplateProps } from "keycloakify/login/TemplateProps";
import { AuthLayout } from "../../../src/components/AuthLayout";

const TITLES: Partial<Record<KcContext["pageId"], string>> = {
  "login.ftl": "Vuelve a la conversación.",
  "register.ftl": "Únete a la conversación.",
  "login-update-password.ftl": "Elige una contraseña nueva.",
};

export default function Template(props: TemplateProps<KcContext, I18n>) {
  const { kcContext, doUseDefaultCss, displayMessage = true, displayInfo = false, headerNode, infoNode, children } = props;
  const { message, isAppInitiatedAction, pageId } = kcContext;
  const { isReadyToRender } = useInitialize({ kcContext, doUseDefaultCss });

  useEffect(() => {
    document.title = "Cotorra";
  }, []);

  if (!isReadyToRender) return null;

  return (
    <AuthLayout title={TITLES[pageId] ?? "Cotorra"} subtitle="">
      <h2>{headerNode}</h2>
      {displayMessage && message !== undefined && (message.type !== "warning" || !isAppInitiatedAction) && (
        <p role="alert" dangerouslySetInnerHTML={{ __html: kcSanitize(message.summary) }} />
      )}
      {children}
      {displayInfo && <div>{infoNode}</div>}
    </AuthLayout>
  );
}
