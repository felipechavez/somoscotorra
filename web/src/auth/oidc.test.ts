import { describe, expect, it } from "vitest";
import { errorText, mfaResultText, passwordResultText, reauthResultText, startUrl } from "./oidc";

describe("startUrl", () => {
  it("sin opciones va al inicio del flujo, sin parámetros", () => {
    expect(startUrl()).toBe("/api/auth/oidc/start");
  });

  it("codifica el destino y no pone parámetros que no se piden", () => {
    expect(startUrl({ returnTo: "/servers/abc?x=1&y=2" })).toBe("/api/auth/oidc/start?returnTo=%2Fservers%2Fabc%3Fx%3D1%26y%3D2");
    expect(startUrl({ returnTo: undefined, intent: undefined, invite: undefined })).toBe("/api/auth/oidc/start");
  });

  it("registro con invitación y destino", () => {
    const url = new URL(startUrl({ intent: "register", invite: "codigo ficticio&x", returnTo: "/invite/codigo" }), "http://localhost");
    expect(url.pathname).toBe("/api/auth/oidc/start");
    expect(Object.fromEntries(url.searchParams)).toEqual({ intent: "register", invite: "codigo ficticio&x", returnTo: "/invite/codigo" });
  });

  it("la pista de correo va como login_hint codificado y solo si se pide", () => {
    expect(startUrl({ returnTo: "/", loginHint: "ana+a@example.com" })).toBe("/api/auth/oidc/start?returnTo=%2F&login_hint=ana%2Ba%40example.com");
    expect(startUrl({ loginHint: "" })).toBe("/api/auth/oidc/start");
  });

  it("reautenticación y acciones de Keycloak", () => {
    expect(startUrl({ purpose: "reauth", returnTo: "/settings/account" })).toBe("/api/auth/oidc/start?returnTo=%2Fsettings%2Faccount&purpose=reauth");
    for (const action of ["update_password", "configure_totp", "webauthn_register", "recovery_codes"] as const) {
      expect(new URL(startUrl({ action, returnTo: "/settings/security" }), "http://localhost").searchParams.get("action")).toBe(action);
    }
  });
});

describe("textos de los retornos", () => {
  it("cada error conocido tiene su texto y uno desconocido, el genérico", () => {
    for (const code of ["invite_required", "invite_invalid", "account_conflict", "account_unavailable", "oidc", "session", "mfa_required"]) {
      expect(errorText(code)).toBeTruthy();
    }
    expect(errorText("invite_required")).toMatch(/invitación/);
    expect(errorText("inventado")).toBe("No se ha podido iniciar sesión. Inténtalo de nuevo.");
    expect(errorText("toString")).toBe("No se ha podido iniciar sesión. Inténtalo de nuevo.");
    expect(errorText(null)).toBeNull();
    expect(errorText("")).toBeNull();
  });

  it("?password= y ?mfa= distinguen éxito, cancelación y error", () => {
    expect(passwordResultText("changed")).toMatchObject({ error: false });
    expect(passwordResultText("cancelled")).toMatchObject({ error: false });
    expect(passwordResultText("error")).toMatchObject({ error: true });
    expect(passwordResultText("otra")).toBeNull();
    expect(passwordResultText(null)).toBeNull();
    expect(mfaResultText("done")).toMatchObject({ error: false });
    expect(mfaResultText("cancelled")).toMatchObject({ error: false });
    expect(mfaResultText("error")).toMatchObject({ error: true });
    expect(mfaResultText("otra")).toBeNull();
  });

  it("?reauth= solo conoce «error»: cualquier otro valor no muestra nada (no se refleja texto de la URL)", () => {
    expect(reauthResultText("error")).toMatch(/No se ha podido confirmar tu identidad/);
    expect(reauthResultText("<script>alert(1)</script>")).toBeNull();
    expect(reauthResultText("done")).toBeNull();
    expect(reauthResultText(null)).toBeNull();
  });
});
