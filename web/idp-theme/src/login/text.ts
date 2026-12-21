import { kcSanitize } from "keycloakify/lib/kcSanitize";

/** Texto plano de un mensaje de Keycloak (llegan como HTML), para pintarlo con React sin `innerHTML`. */
export const plainText = (html: string) => new DOMParser().parseFromString(kcSanitize(html), "text/html").body.textContent ?? "";

type Fields = { existsError: (name: string) => boolean; get: (name: string) => string };

/** El error de Keycloak de un campo, o `undefined`. */
export const fieldError = (messages: Fields, name: string) =>
  messages.existsError(name) ? plainText(messages.get(name)) : undefined;
