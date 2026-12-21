import { plainText } from "../text";
import type { Props } from "./types";

export default function ErrorPage({ kcContext, i18n, Template, classes }: Props<"error.ftl">) {
  const { message, client, skipLink } = kcContext;
  return (
    <Template kcContext={kcContext} i18n={i18n} classes={classes} doUseDefaultCss={false} headerNode="Algo ha fallado." displayMessage={false}>
      <p className="alert" role="alert">{plainText(message.summary)}</p>
      {!skipLink && client?.baseUrl && <a href={client.baseUrl}>Volver a Cotorra</a>}
    </Template>
  );
}
