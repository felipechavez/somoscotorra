import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { PASSWORD_POLICY_ERROR } from "../components/passwordPolicy";
import { InvitePage, RegisterPage } from "./AuthPages";

const register = vi.fn<(email: string, displayName: string, password: string, inviteCode: string) => Promise<void>>();

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ status: "anonymous", register }) }));
vi.mock("../api/client", () => ({ invitesApi: { accept: vi.fn() } }));

const VALIDA = "Clave-Ficticia-1";

const renderPage = () => render(<MemoryRouter><RegisterPage /></MemoryRouter>);
const field = () => screen.getByLabelText("Contraseña") as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Crear cuenta" }));
const rules = () => within(screen.getByRole("list", { name: "Requisitos de la contraseña" })).getAllByRole("listitem").map((item) => item.textContent);

beforeEach(() => {
  register.mockReset();
  register.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("registro", () => {
  it("el botón del ojo muestra y oculta la contraseña sin enviar el formulario", () => {
    renderPage();
    const toggle = screen.getByRole("button", { name: "Mostrar contraseña" });
    expect(field().type).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(field().type).toBe("text");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(field().type).toBe("password");
    expect(register).not.toHaveBeenCalled();
  });

  it("la lista y el nivel siguen lo escrito, con texto además del color", () => {
    renderPage();
    expect(rules().every((text) => text?.endsWith("(pendiente)"))).toBe(true);
    type("Contraseña", "abc");
    expect(rules().filter((text) => text?.endsWith("(cumplido)"))).toEqual(["Una letra minúscula (a-z) (cumplido)"]);
    expect(screen.getByText("Débil")).toBeTruthy();
    type("Contraseña", VALIDA);
    expect(rules().every((text) => text?.endsWith("(cumplido)"))).toBe(true);
    expect(screen.getByText("Fuerte")).toBeTruthy();
  });

  it("no envía si la contraseña no cumple los requisitos", () => {
    renderPage();
    type("Contraseña", "corta");
    type("Repite la contraseña", "corta");
    submit();
    expect(screen.getByText(PASSWORD_POLICY_ERROR)).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    // El campo queda descrito por el error, el nivel y la lista a la vez.
    const described = field().getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!.textContent);
    expect(described).toHaveLength(3);
    expect(described[0]).toBe(PASSWORD_POLICY_ERROR);
    expect(described[1]).toContain("Seguridad de la contraseña: ");
    expect(described[2]).toContain("Al menos 10 caracteres");
    expect(register).not.toHaveBeenCalled();
  });

  it("no envía si la repetición no coincide", () => {
    renderPage();
    type("Contraseña", VALIDA);
    type("Repite la contraseña", `${VALIDA}x`);
    submit();
    expect(screen.getByText("Las contraseñas no coinciden.")).toBeTruthy();
    expect(register).not.toHaveBeenCalled();
  });

  it("envía una sola contraseña cuando cumple y coincide", async () => {
    renderPage();
    type("Correo electrónico", "usuario@example.com");
    type("Nombre visible", "Usuario Ficticio");
    type("Contraseña", VALIDA);
    type("Repite la contraseña", VALIDA);
    submit();
    await waitFor(() => expect(register).toHaveBeenCalledWith("usuario@example.com", "Usuario Ficticio", VALIDA, ""));
  });

  it("muestra en el campo el error de contraseña de la API", async () => {
    register.mockRejectedValue(new ApiError(400, "Error", "x", { password: ["Rechazada por el servidor."] }));
    renderPage();
    type("Contraseña", VALIDA);
    type("Repite la contraseña", VALIDA);
    submit();
    expect(await screen.findByText("Rechazada por el servidor.")).toBeTruthy();
  });

  it("el enlace de invitación sin sesión pide lo mismo y rellena el código", () => {
    render(
      <MemoryRouter initialEntries={["/invite/codigo-ficticio"]}>
        <Routes><Route path="/invite/:code" element={<InvitePage />} /></Routes>
      </MemoryRouter>,
    );
    expect(screen.getByLabelText("Repite la contraseña")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mostrar contraseña" })).toBeTruthy();
    expect((screen.getByLabelText("Código de invitación (opcional)") as HTMLInputElement).value).toBe("codigo-ficticio");
  });
});
