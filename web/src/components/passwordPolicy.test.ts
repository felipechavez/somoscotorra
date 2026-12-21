import { describe, expect, it } from "vitest";
import { meetsPasswordPolicy, passwordStrength } from "./passwordPolicy";
import vectors from "./passwordPolicy.vectors.json";

describe("política de contraseñas", () => {
  // La misma tabla la usan `PasswordPolicyTests.cs` de la API y el realm de Keycloak.
  it.each(vectors)("$case: cumple = $valid", ({ value, valid }) => {
    expect(meetsPasswordPolicy(value)).toBe(valid);
  });

  it("solo es «Fuerte» si cumple todos los requisitos", () => {
    expect(["", "a", "aB", "aB1", "aB1-", "aaaaaaaaaaB1", "Abcdefg-1x"].map((v) => passwordStrength(v).label))
      .toEqual(["", "Débil", "Débil", "Media", "Buena", "Buena", "Fuerte"]);
  });
});
