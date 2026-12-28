import { plainText } from "../text";
import type { Props } from "./types";

export default function Info({ kcContext, i18n, Template, classes }: Props<"info.ftl">) {
  const { message, messageHeader, requiredActions, skipLink, pageRedirectUri, actionUri, client } = kcContext;
  // Keycloak dice «Cuenta actualizada» al terminar cualquier acción por correo. La recuperación llega con el cliente de la
  // app; las que envía un administrador, con `_system`, y conservan el texto de Keycloak.
  const recovered = messageHeader === "accountUpdatedTitle" && client.clientId === "cotorra-api";
  const summary = recovered
    ? "Ya puedes volver a Cotorra, en el navegador o en la app de escritorio, y entrar con tu contraseña nueva."
    : plainText(message.summary);
  const header = recovered ? "Contraseña cambiada" : messageHeader && plainText(i18n.advancedMsgStr(messageHeader));
  const actions = requiredActions?.map((action) => plainText(i18n.advancedMsgStr(`requiredAction.${action}`))).join(", ");
  // Sin ninguna URL (p. ej. al terminar la recuperación por correo), a la app: es el mismo origen, también en el escritorio.
  const link = pageRedirectUri
    ? { href: pageRedirectUri, text: "Volver a Cotorra" }
    : actionUri
      ? { href: actionUri, text: "Continuar" }
      : { href: client.baseUrl || "/login", text: "Volver a Cotorra" };

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      classes={classes}
      doUseDefaultCss={false}
      headerNode={header || summary}
      displayMessage={false}
    >
      {(messageHeader || actions) && <p role="status">{actions ? `${summary} ${actions}` : summary}</p>}
      {!skipLink && <a href={link.href}>{link.text}</a>}
    </Template>
  );
}
