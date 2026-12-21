import { useState } from "react";
import { CancelAction } from "./CancelAction";
import type { Props } from "./types";

const FILE_NAME = "cotorra-codigos-de-recuperacion.txt";

/** Copiar, descargar e imprimir se hacen aquí, sin scripts en línea ni recursos externos. */
export default function LoginRecoveryAuthnCodeConfig({ kcContext, i18n, Template, classes }: Props<"login-recovery-authn-code-config.ftl">) {
  const { url, isAppInitiatedAction, recoveryAuthnCodesConfigBean: codes } = kcContext;
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState("");
  const list = codes.generatedRecoveryAuthnCodesList.map((code) => `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`);
  const text = `Códigos de recuperación de Cotorra. Cada uno sirve una sola vez.\n\n${list.map((code, i) => `${i + 1}: ${code}`).join("\n")}\n`;

  function copy() {
    const failed = () => setCopied("No se han podido copiar. Descárgalos o cópialos a mano.");
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(text).then(() => setCopied("Códigos copiados."), failed);
  }

  function download() {
    const href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = href;
    link.download = FILE_NAME;
    link.click();
    URL.revokeObjectURL(href);
  }

  return (
    <Template kcContext={kcContext} i18n={i18n} classes={classes} doUseDefaultCss={false} headerNode="Guarda tus códigos de recuperación.">
      <p>Te servirán para entrar si pierdes el móvil. Cada uno funciona una sola vez y no se volverán a mostrar.</p>
      <ol id="kc-recovery-codes-list" className="kc-codes">
        {list.map((code) => <li key={code}>{code}</li>)}
      </ol>
      <div className="kc-actions">
        <button type="button" className="secondary" onClick={copy}>Copiar</button>
        <button type="button" className="secondary" onClick={download}>Descargar</button>
        <button type="button" className="secondary" onClick={() => window.print()}>Imprimir</button>
      </div>
      <p className="hint" role="status">{copied}</p>
      <form id="kc-recovery-codes-settings-form" action={url.loginAction} method="post">
        <label className="kc-check">
          <input id="kcRecoveryCodesConfirmationCheck" type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          He guardado los códigos en un lugar seguro.
        </label>
        <input type="hidden" name="generatedRecoveryAuthnCodes" value={codes.generatedRecoveryAuthnCodesAsString} />
        <input type="hidden" name="generatedAt" value={codes.generatedAt} />
        <input type="hidden" name="userLabel" value="Códigos de recuperación" />
        <button id="saveRecoveryAuthnCodesBtn" type="submit" disabled={!saved}>Continuar</button>
        <CancelAction show={isAppInitiatedAction} />
      </form>
    </Template>
  );
}
