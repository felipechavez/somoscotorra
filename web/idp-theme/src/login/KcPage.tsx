import { Suspense } from "react";
import DefaultPage from "keycloakify/login/DefaultPage";
import type { KcContext } from "keycloakify/login/KcContext";
import UserProfileFormFields from "keycloakify/login/UserProfileFormFields";
import { useI18n } from "./i18n";
import ErrorPage from "./pages/Error";
import Info from "./pages/Info";
import Login from "./pages/Login";
import LoginConfigTotp from "./pages/LoginConfigTotp";
import LoginOtp from "./pages/LoginOtp";
import LoginRecoveryAuthnCodeConfig from "./pages/LoginRecoveryAuthnCodeConfig";
import LoginRecoveryAuthnCodeInput from "./pages/LoginRecoveryAuthnCodeInput";
import LoginResetPassword from "./pages/LoginResetPassword";
import LoginUpdatePassword from "./pages/LoginUpdatePassword";
import Register from "./pages/Register";
import SelectAuthenticator from "./pages/SelectAuthenticator";
import WebauthnAuthenticate from "./pages/WebauthnAuthenticate";
import WebauthnError from "./pages/WebauthnError";
import WebauthnRegister from "./pages/WebauthnRegister";
import Template from "./Template";
import "./theme.css";

const classes = {};

/** Páginas propias; el resto usa las de Keycloakify dentro del mismo marco. */
export default function KcPage({ kcContext }: { kcContext: KcContext }) {
  const { i18n } = useI18n({ kcContext });
  const common = { i18n, classes, Template, doUseDefaultCss: false };

  function page() {
    switch (kcContext.pageId) {
      case "login.ftl": return <Login {...common} kcContext={kcContext} />;
      case "login-reset-password.ftl": return <LoginResetPassword {...common} kcContext={kcContext} />;
      case "register.ftl": return <Register {...common} kcContext={kcContext} />;
      case "login-update-password.ftl": return <LoginUpdatePassword {...common} kcContext={kcContext} />;
      case "error.ftl": return <ErrorPage {...common} kcContext={kcContext} />;
      case "info.ftl": return <Info {...common} kcContext={kcContext} />;
      case "login-otp.ftl": return <LoginOtp {...common} kcContext={kcContext} />;
      case "login-config-totp.ftl": return <LoginConfigTotp {...common} kcContext={kcContext} />;
      case "login-recovery-authn-code-config.ftl": return <LoginRecoveryAuthnCodeConfig {...common} kcContext={kcContext} />;
      case "login-recovery-authn-code-input.ftl": return <LoginRecoveryAuthnCodeInput {...common} kcContext={kcContext} />;
      case "select-authenticator.ftl": return <SelectAuthenticator {...common} kcContext={kcContext} />;
      case "webauthn-register.ftl": return <WebauthnRegister {...common} kcContext={kcContext} />;
      case "webauthn-authenticate.ftl": return <WebauthnAuthenticate {...common} kcContext={kcContext} />;
      case "webauthn-error.ftl": return <WebauthnError {...common} kcContext={kcContext} />;
      default:
        return <DefaultPage {...common} kcContext={kcContext} UserProfileFormFields={UserProfileFormFields} doMakeUserConfirmPassword />;
    }
  }

  return <Suspense>{page()}</Suspense>;
}
