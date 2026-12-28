import { i18nBuilder } from "keycloakify/login";

// Keycloakify evalúa este objeto al construir el JAR: solo admite literales (no importar constantes).
// El texto es el de PASSWORD_POLICY_ERROR (src/components/passwordPolicy.ts).
const builder = i18nBuilder
  .withThemeName<"cotorra">()
  .withCustomTranslations({
    es: {
      invalidPasswordRegexPatternMessage:
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).",
      invalidPasswordMinLengthMessage:
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).",
      invalidPasswordMaxLengthMessage:
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).",
      // Una cuenta bloqueada responde igual que una contraseña o un código erróneos, para no delatar que existe (A-05).
      accountTemporarilyDisabledMessage: "Usuario o contraseña incorrectos.",
      accountPermanentlyDisabledMessage: "Usuario o contraseña incorrectos.",
      accountTemporarilyDisabledMessageTotp: "El código de autenticación no es válido.",
      accountPermanentlyDisabledMessageTotp: "El código de autenticación no es válido.",
      // Recuperación por correo (plan 015). El aviso es igual exista o no la cuenta: no debe confirmarlo (RNF-01).
      emailSentMessage:
        "Si hay una cuenta con ese correo, recibirás un enlace para elegir una contraseña nueva. Caduca en 15 minutos. Revisa también el correo no deseado.",
      missingUsernameMessage: "Escribe tu correo electrónico.",
      expiredActionTokenNoSessionMessage: "Este enlace ha caducado. Para pedir otro, entra en Cotorra y pulsa «¿La olvidaste?».",
      expiredActionTokenSessionExistsMessage: "Este enlace ha caducado. Para pedir otro, entra en Cotorra y pulsa «¿La olvidaste?».",
      // Sirve tanto para el enlace ya usado como para el que caduca a mitad del recorrido.
      expiredActionMessage: "Este enlace ya se ha usado o ha caducado. Para pedir otro, entra en Cotorra y pulsa «¿La olvidaste?».",
      // Passkeys: Keycloak 26.8 no trae en español los errores nuevos y Keycloakify las llama «clave de seguridad».
      "webauthn-display-name": "Passkey",
      "webauthn-help-text": "Confirma con tu huella, tu cara, el PIN del equipo o una llave de seguridad.",
      "webauthn-error-api-not-allowed": "No se ha completado la operación con la passkey: se ha cancelado, ha tardado demasiado o no está permitida aquí. Inténtalo de nuevo.",
      "webauthn-error-api-security": "Error de seguridad al usar la passkey. Comprueba que estás en el sitio correcto e inténtalo de nuevo.",
      "webauthn-error-duplicated-device": "Ya existe un dispositivo con ese nombre.",
      "webauthn-error-user-not-present": "Hace falta que confirmes en el dispositivo.",
      "webauthn-error-user-not-verified": "Hace falta verificar tu identidad en el dispositivo.",
      "webauthn-error-bad-origin": "La passkey no corresponde a este sitio.",
      "webauthn-error-bad-rpid": "La passkey no corresponde a este sitio.",
      "webauthn-error-bad-challenge": "La petición de la passkey ha caducado. Inténtalo de nuevo.",
      "webauthn-error-bad-signature": "No se ha podido verificar la passkey.",
      "webauthn-error-registration-not-allowed-aaguid": "Este modelo de llave no está permitido. Usa otra.",
      "webauthn-error-registration-aaguid-attestation-required": "Esta llave no se puede verificar. Usa otra.",
      "webauthn-error-registration-attachment-mismatch": "Este tipo de llave no está permitido. Usa otra.",
    },
  })
  .build();

const { useI18n } = builder;
type I18n = typeof builder.ofTypeI18n;

export { useI18n, type I18n };
