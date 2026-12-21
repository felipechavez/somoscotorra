/**
 * Política de contraseñas nuevas (registro y cambio). Debe coincidir con ASP.NET Identity (`Program.cs` de la API):
 * mayúscula, minúscula y número solo ASCII, y «símbolo» es cualquier otro carácter (la ñ y el espacio cuentan).
 */
export const PASSWORD_RULES = [
  { id: "length", label: "Al menos 10 caracteres", test: (value: string) => value.length >= 10 },
  { id: "upper", label: "Una letra mayúscula (A-Z)", test: (value: string) => /[A-Z]/.test(value) },
  { id: "lower", label: "Una letra minúscula (a-z)", test: (value: string) => /[a-z]/.test(value) },
  { id: "digit", label: "Un número (0-9)", test: (value: string) => /[0-9]/.test(value) },
  { id: "symbol", label: "Un símbolo (!, @, #, $...)", test: (value: string) => /[^A-Za-z0-9]/.test(value) },
] as const;

export const PASSWORD_POLICY_ERROR =
  "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).";

export const PASSWORD_MISMATCH_ERROR = "Las contraseñas no coinciden.";

/** El máximo que admiten la API y el realm. No sale en la lista de requisitos. */
const PASSWORD_MAX_LENGTH = 128;

export const meetsPasswordPolicy = (value: string) =>
  value.length <= PASSWORD_MAX_LENGTH && PASSWORD_RULES.every((rule) => rule.test(value));

const STRENGTH_LABELS = ["", "Débil", "Media", "Buena", "Fuerte"] as const;

/** Nivel de 0 (vacía) a 4. El 4 («Fuerte») solo se alcanza cumpliendo todos los requisitos. */
export function passwordStrength(value: string): { level: number; label: string } {
  const met = PASSWORD_RULES.filter((rule) => rule.test(value)).length;
  const level = !value ? 0 : met === PASSWORD_RULES.length ? 4 : Math.max(1, met - 1);
  return { level, label: STRENGTH_LABELS[level] ?? "" };
}
