import { describe, expect, it } from "vitest";
import { meetsPasswordPolicy, passwordStrength } from "./passwordPolicy";

describe("política de contraseñas", () => {
  // Misma tabla que `PasswordPolicyTests.cs` de la API.
  it.each([
    ["Abcdefg-1x", true],
    ["Abcdef-1x", false], // 9 caracteres
    ["abcdefg-1x", false],
    ["ABCDEFG-1X", false],
    ["Abcdefg-xx", false],
    ["Abcdefg12x", false],
    ["Abcdefg 1x", true], // el espacio es un símbolo
    ["Abcdefgñ1x", true], // la ñ también
    ["Abcdefgá1x", true], // y una vocal con tilde
    ["Ábcdefg-1x", false], // que no cuenta como mayúscula A-Z
    ["Abcdefg-١x", false], // un dígito no ASCII no es un número 0-9
  ])("%s cumple: %s", (value, expected) => {
    expect(meetsPasswordPolicy(value)).toBe(expected);
  });

  it("solo es «Fuerte» si cumple todos los requisitos", () => {
    expect(["", "a", "aB", "aB1", "aB1-", "aaaaaaaaaaB1", "Abcdefg-1x"].map((v) => passwordStrength(v).label))
      .toEqual(["", "Débil", "Débil", "Media", "Buena", "Buena", "Fuerte"]);
  });
});
