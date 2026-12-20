import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { REAUTH_WINDOW_MS, resetSessionForTests, setAccessToken, tokenReauthenticatedAt } from "../api/session";
import { ReauthGate } from "./ReauthGate";
import { isReauthRequired, useRecentAuth } from "./recentAuth";

const goTo = vi.fn<(url: string) => void>();
vi.mock("../auth/oidc", async (importOriginal) => ({ ...(await importOriginal<typeof import("../auth/oidc")>()), goTo: (url: string) => goTo(url) }));

/** JWT sin firma con las claims dadas: la web solo lee `exp` y `rat`. */
const jwt = (claims: Record<string, unknown>) => `cabecera.${btoa(JSON.stringify(claims))}.firma`;
const secondsAgo = (seconds: number) => Math.floor(Date.now() / 1000) - seconds;

function Probe() {
  const gate = useRecentAuth();
  return (
    <>
      <ReauthGate gate={gate} returnTo="/settings/account"><button type="button">Guardar</button></ReauthGate>
      <button type="button" onClick={gate.expire}>Simular 403</button>
    </>
  );
}

beforeEach(() => {
  resetSessionForTests();
  goTo.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("tokenReauthenticatedAt", () => {
  it("lee `rat` en segundos y devuelve milisegundos", () => {
    expect(tokenReauthenticatedAt(jwt({ rat: 1_700_000_000 }))).toBe(1_700_000_000_000);
  });

  it.each([[{}], [{ rat: "123" }], [{ rat: 0 }], [{ rat: -5 }], [{ rat: null }]])("sin un `rat` numérico y positivo (%j) da null", (claims) => {
    expect(tokenReauthenticatedAt(jwt(claims))).toBeNull();
  });

  it("un token ilegible da null", () => {
    expect(tokenReauthenticatedAt("no-es-un-jwt")).toBeNull();
    expect(tokenReauthenticatedAt("a.%%%.c")).toBeNull();
  });
});

describe("isReauthRequired", () => {
  it("solo un 403 con `reauth: true` (nunca un 401, que cerraría la sesión)", () => {
    expect(isReauthRequired(new ApiError(403, "Prohibido", "x", {}, { reauth: true }))).toBe(true);
    expect(isReauthRequired(new ApiError(403, "Prohibido", "x"))).toBe(false);
    expect(isReauthRequired(new ApiError(403, "Prohibido", "x", {}, { reauth: false }))).toBe(false);
    expect(isReauthRequired(new ApiError(401, "No autorizado", "x", {}, { reauth: true }))).toBe(false);
    expect(isReauthRequired(new Error("x"))).toBe(false);
    expect(isReauthRequired(null)).toBe(false);
  });
});

describe("ReauthGate", () => {
  it("sin `rat` muestra «Confirmar identidad» en lugar del botón que envía", () => {
    setAccessToken(jwt({ exp: secondsAgo(-900) }));
    render(<Probe />);
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
    expect(screen.getByText(/confirma tu identidad con tu contraseña y tu segundo factor/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar identidad" }));
    expect(goTo).toHaveBeenCalledExactlyOnceWith("/api/auth/oidc/start?returnTo=%2Fsettings%2Faccount&purpose=reauth");
  });

  it("sin sesión en memoria tampoco hay botón que envíe", () => {
    render(<Probe />);
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirmar identidad" })).toBeTruthy();
  });

  it("con un `rat` reciente muestra el botón que envía y no el de confirmar", () => {
    setAccessToken(jwt({ rat: secondsAgo(60) }));
    render(<Probe />);
    expect(screen.getByRole("button", { name: "Guardar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirmar identidad" })).toBeNull();
  });

  it("un `rat` de hace seis minutos ya no vale", () => {
    setAccessToken(jwt({ rat: secondsAgo(6 * 60) }));
    render(<Probe />);
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirmar identidad" })).toBeTruthy();
  });

  it("un `rat` vigente caduca solo, sin recargar", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T12:00:00Z") });
    setAccessToken(jwt({ rat: Math.floor(Date.now() / 1000) - 60 }));
    render(<Probe />);
    expect(screen.getByRole("button", { name: "Guardar" })).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(REAUTH_WINDOW_MS);
    });
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirmar identidad" })).toBeTruthy();
  });

  it("un 403 con `reauth` (expire) pasa a pedir la identidad aunque el reloj local diga que vale", () => {
    setAccessToken(jwt({ rat: secondsAgo(10) }));
    render(<Probe />);
    expect(screen.getByRole("button", { name: "Guardar" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Simular 403" }));
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirmar identidad" })).toBeTruthy();
  });

  it("no guarda nada en el navegador", () => {
    setAccessToken(jwt({ rat: secondsAgo(10) }));
    render(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "Simular 403" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar identidad" }));
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});
