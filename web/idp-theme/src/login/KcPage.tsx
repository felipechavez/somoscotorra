import { Suspense } from "react";
import DefaultPage from "keycloakify/login/DefaultPage";
import type { KcContext } from "keycloakify/login/KcContext";
import UserProfileFormFields from "keycloakify/login/UserProfileFormFields";
import { useI18n } from "./i18n";
import Template from "./Template";

// Esqueleto de la prueba de concepto: todas las páginas son las de Keycloakify dentro del marco de la app.
export default function KcPage({ kcContext }: { kcContext: KcContext }) {
  const { i18n } = useI18n({ kcContext });
  return (
    <Suspense>
      <DefaultPage
        kcContext={kcContext}
        i18n={i18n}
        classes={{}}
        Template={Template}
        doUseDefaultCss={false}
        UserProfileFormFields={UserProfileFormFields}
        doMakeUserConfirmPassword
      />
    </Suspense>
  );
}
