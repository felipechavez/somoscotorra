import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountApi } from "../api/client";
import { ApiError } from "../api/errors";
import { refreshSession, resetSessionForTests, setAccessToken } from "../api/session";
import type { MfaMethod } from "../api/types";
import { SecuritySection } from "./SecuritySection";

const goTo = vi.fn<(url: string) => void>();
const flags = { desktop: false, mode: "oidc" as string };

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ mode: flags.mode }) }));
vi.mock("../auth/oidc", async (importOriginal) => ({ ...(await importOriginal<typeof import("../auth/oidc")>()), goTo: (url: string) => goTo(url) }));
vi.mock("../desktop", () => ({ isDesktop: () => flags.desktop }));
vi.mock("../api/client", () => ({ accountApi: { mfa: vi.fn(), deleteMfa: vi.fn() } }));
vi.mock("../api/session", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/session")>()), refreshSession: vi.fn(async () => ({})) }));

const TOTP: MfaMethod = { id: "c-totp", type: "totp", label: "Móvil ficticio", createdAt: "2026-03-05T10:00:00Z" };
const PASSKEY: MfaMethod = { id: "c-key", type: "passkey", label: "Llave ficticia", createdAt: "2026-03-06T10:00:00Z" };
const CODES: MfaMethod = { id: "c-codes", type: "recovery-codes", label: "Códigos de recuperación", createdAt: "2026-03-07T10:00:00Z", remaining: 9 };

function Where() {
  const { pathname, search } = useLocation();
  return <span data-testid="donde">{pathname}{search}</span>;
}

function renderAt(path = "/settings/security") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/settings/security" element={<SecuritySection />} />
        <Route path="/settings/account" element={<p>Mi cuenta</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const reauthenticated = () => setAccessToken(`cabecera.${btoa(JSON.stringify({ rat: Math.floor(Date.now() / 1000) - 20 }))}.firma`);
const methods = () => screen.getByRole("list", { name: "Métodos de verificación" });

beforeEach(() => {
  resetSessionForTests();
  flags.desktop = false;
  flags.mode = "oidc";
  goTo.mockReset();
  vi.mocked(accountApi.mfa).mockReset().mockResolvedValue([TOTP, CODES]);
  vi.mocked(accountApi.deleteMfa).mockReset().mockResolvedValue(undefined);
  vi.mocked(refreshSession).mockClear();
});
afterEach(cleanup);

describe("sección «Seguridad»", () => {
  it.each(["local", "dual"])("en el modo %s no existe: vuelve a Mi cuenta sin pedir nada", (mode) => {
    flags.mode = mode;
    renderAt();
    expect(screen.getByText("Mi cuenta")).toBeTruthy();
    expect(accountApi.mfa).not.toHaveBeenCalled();
  });

  it("mientras no se conoce el modo espera, sin pedir los métodos", () => {
    flags.mode = "loading";
    renderAt();
    expect(screen.getByRole("status").textContent).toBe("Cargando…");
    expect(accountApi.mfa).not.toHaveBeenCalled();
  });

  it("lista los métodos con su nombre, la fecha y los códigos que quedan", async () => {
    vi.mocked(accountApi.mfa).mockResolvedValue([TOTP, PASSKEY, CODES]);
    renderAt();
    const lista = await waitFor(() => methods());
    const items = within(lista).getAllByRole("listitem").map((item) => item.textContent ?? "");
    expect(items).toHaveLength(3);
    expect(items[0]).toContain("App de autenticación");
    expect(items[0]).toContain("Móvil ficticio");
    expect(items[0]).toMatch(/Añadido el \d+\/\d+\/2026/);
    expect(items[1]).toContain("Passkey");
    expect(items[1]).toContain("Llave ficticia");
    expect(items[2]).toContain("Quedan 9 códigos");
    // El nombre por defecto de los códigos no se repite.
    expect(items[2]!.match(/Códigos de recuperación/g)).toHaveLength(1);
  });

  it("los botones de añadir y regenerar navegan a la acción de Keycloak con el destino /settings/security", async () => {
    renderAt();
    await screen.findByRole("list", { name: "Métodos de verificación" });
    const url = (action: string) => `/api/auth/oidc/start?returnTo=%2Fsettings%2Fsecurity&action=${action}`;
    fireEvent.click(screen.getByRole("button", { name: "Añadir app de autenticación" }));
    expect(goTo).toHaveBeenLastCalledWith(url("configure_totp"));
    fireEvent.click(screen.getByRole("button", { name: "Añadir passkey" }));
    expect(goTo).toHaveBeenLastCalledWith(url("webauthn_register"));
    fireEvent.click(screen.getByRole("button", { name: "Regenerar códigos de recuperación" }));
    expect(goTo).toHaveBeenLastCalledWith(url("recovery_codes"));
    expect(goTo).toHaveBeenCalledTimes(3);
  });

  it("en la app de escritorio no ofrece passkeys y explica que se añaden desde el navegador", async () => {
    flags.desktop = true;
    renderAt();
    await screen.findByRole("list", { name: "Métodos de verificación" });
    expect(screen.queryByRole("button", { name: "Añadir passkey" })).toBeNull();
    expect(screen.getByText(/desde el navegador/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Añadir app de autenticación" })).toBeTruthy();
  });

  it("?mfa=done se anuncia y la URL queda limpia; ?mfa=error es una alerta", async () => {
    renderAt("/settings/security?mfa=done");
    expect((await screen.findByRole("status", { name: "" })).textContent).toBeTruthy();
    expect(screen.getByText(/está guardado/)).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("donde").textContent).toBe("/settings/security"));
    cleanup();
    renderAt("/settings/security?mfa=error");
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se ha podido completar/);
  });

  it("si no se pueden leer los métodos lo dice y permite reintentar", async () => {
    vi.mocked(accountApi.mfa).mockRejectedValueOnce(new ApiError(503, "No disponible", "No se pudo contactar con el proveedor de identidad."));
    renderAt();
    expect((await screen.findByRole("alert")).textContent).toMatch(/proveedor de identidad/);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await screen.findByRole("list", { name: "Métodos de verificación" });
    expect(accountApi.mfa).toHaveBeenCalledTimes(2);
  });
});

describe("quitar un método", () => {
  it("sin `rat` no hay «Quitar» y sí «Confirmar identidad», que vuelve a /settings/security", async () => {
    vi.mocked(accountApi.mfa).mockResolvedValue([TOTP, PASSKEY, CODES]);
    renderAt();
    await screen.findByRole("list", { name: "Métodos de verificación" });
    expect(screen.queryByRole("button", { name: /^Quitar/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar identidad" }));
    expect(goTo).toHaveBeenCalledExactlyOnceWith("/api/auth/oidc/start?returnTo=%2Fsettings%2Fsecurity&purpose=reauth");
    expect(accountApi.deleteMfa).not.toHaveBeenCalled();
  });

  it("con un único segundo factor no se ofrece quitarlo y se explica por qué; los códigos no cuentan", async () => {
    reauthenticated();
    renderAt();
    await screen.findByRole("list", { name: "Métodos de verificación" });
    const quitarApp = screen.getByRole("button", { name: "Quitar App de autenticación Móvil ficticio" }) as HTMLButtonElement;
    expect(quitarApp.disabled).toBe(true);
    expect(screen.getByText(/único segundo factor/)).toBeTruthy();
    expect(quitarApp.getAttribute("aria-describedby")).toBeTruthy();
    // Los códigos de recuperación sí se pueden quitar.
    expect((screen.getByRole("button", { name: "Quitar Códigos de recuperación" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("con dos factores y `rat` vigente pide confirmación, lo quita, renueva el token y recarga la lista", async () => {
    reauthenticated();
    vi.mocked(accountApi.mfa).mockResolvedValueOnce([TOTP, PASSKEY, CODES]).mockResolvedValueOnce([PASSKEY, CODES]);
    renderAt();
    await screen.findByRole("list", { name: "Métodos de verificación" });
    fireEvent.click(screen.getByRole("button", { name: "Quitar App de autenticación Móvil ficticio" }));
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo.textContent).toMatch(/Se cerrarán tus otras sesiones/);
    expect(accountApi.deleteMfa).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Quitar" }));

    await waitFor(() => expect(accountApi.deleteMfa).toHaveBeenCalledExactlyOnceWith("c-totp"));
    await waitFor(() => expect(accountApi.mfa).toHaveBeenCalledTimes(2));
    expect(refreshSession).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(within(methods()).getAllByRole("listitem")).toHaveLength(2));
    expect(methods().textContent).not.toContain("App de autenticación");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancelar no quita nada", async () => {
    reauthenticated();
    vi.mocked(accountApi.mfa).mockResolvedValue([TOTP, PASSKEY, CODES]);
    renderAt();
    await screen.findByRole("list", { name: "Métodos de verificación" });
    fireEvent.click(screen.getByRole("button", { name: "Quitar Passkey Llave ficticia" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(accountApi.deleteMfa).not.toHaveBeenCalled();
  });

  it("un 403 con `reauth` explica que hay que confirmar la identidad y no cierra la sesión", async () => {
    reauthenticated();
    vi.mocked(accountApi.mfa).mockResolvedValue([TOTP, PASSKEY, CODES]);
    vi.mocked(accountApi.deleteMfa).mockRejectedValue(new ApiError(403, "Prohibido", "x", {}, { reauth: true }));
    renderAt();
    await screen.findByRole("list", { name: "Métodos de verificación" });
    fireEvent.click(screen.getByRole("button", { name: "Quitar Passkey Llave ficticia" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Quitar" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Confirma tu identidad para quitar este método.");
    expect(refreshSession).not.toHaveBeenCalled();
    // Tras cerrar el diálogo, la sección pide la identidad en lugar de ofrecer quitar.
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("button", { name: /^Quitar/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirmar identidad" })).toBeTruthy();
  });

  it("un 409 de la API (último factor) se muestra con su texto", async () => {
    reauthenticated();
    vi.mocked(accountApi.mfa).mockResolvedValue([TOTP, PASSKEY, CODES]);
    vi.mocked(accountApi.deleteMfa).mockRejectedValue(new ApiError(409, "Conflicto", "No puedes quitar tu único segundo factor: añade otro antes."));
    renderAt();
    await screen.findByRole("list", { name: "Métodos de verificación" });
    fireEvent.click(screen.getByRole("button", { name: "Quitar Passkey Llave ficticia" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Quitar" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/único segundo factor/);
  });
});
