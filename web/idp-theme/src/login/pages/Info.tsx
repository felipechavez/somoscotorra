import { plainText } from "../text";
import type { Props } from "./types";

export default function Info({ kcContext, i18n, Template, classes }: Props<"info.ftl">) {
  const { message, messageHeader, requiredActions, skipLink, pageRedirectUri, actionUri, client } = kcContext;
  const summary = plainText(message.summary);
  const actions = requiredActions?.map((action) => plainText(i18n.advancedMsgStr(`requiredAction.${action}`))).join(", ");
  const link = pageRedirectUri
    ? { href: pageRedirectUri, text: "Volver a Cotorra" }
    : actionUri
      ? { href: actionUri, text: "Continuar" }
      : client.baseUrl
        ? { href: client.baseUrl, text: "Volver a Cotorra" }
        : null;

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      classes={classes}
      doUseDefaultCss={false}
      headerNode={messageHeader ? plainText(i18n.advancedMsgStr(messageHeader)) : summary}
      displayMessage={false}
    >
      {(messageHeader || actions) && <p role="status">{actions ? `${summary} ${actions}` : summary}</p>}
      {!skipLink && link && <a href={link.href}>{link.text}</a>}
    </Template>
  );
}
