import { i18nBuilder } from "keycloakify/login";

// Keycloakify evalúa este objeto al construir el JAR: solo admite literales (no importar constantes).
// El texto es el de PASSWORD_POLICY_ERROR (src/components/passwordPolicy.ts).
const { useI18n } = i18nBuilder
  .withThemeName<"cotorra">()
  .withCustomTranslations({
    es: {
      invalidPasswordRegexPatternMessage:
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).",
      invalidPasswordMinLengthMessage:
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).",
      invalidPasswordMaxLengthMessage:
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).",
    },
  })
  .build();

export { useI18n };
