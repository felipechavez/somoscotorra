import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { PASSWORD_POLICY_ERROR } from "../components/passwordPolicy";
import { InvitePage, LoginPage, RegisterPage } from "./AuthPages";

const register = vi.fn<(email: string, displayName: string, password: string, inviteCode: string) => Promise<void>>();

const login = vi.fn<(email: string, password: string) => Promise<void>>();
const accept = vi.fn<(code: string) => Promise<never>>();
const goTo = vi.fn<(url: string) => void>();
const oidcRegister = vi.fn<(email: string, displayName: string, password: string, inviteCode?: string) => Promise<void>>();
const retryMode = vi.fn();
let status = "anonymous";
// Sin `mode` (undefined) las páginas siguen el flujo de contraseña de siempre: así se prueban los modos local y dual.
let mode: string | undefined;

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ status, register, login, mode, retryMode }) }));
vi.mock("../auth/oidc", async (importOriginal) => ({ ...(await importOriginal<typeof import("../auth/oidc")>()), goTo: (url: string) => goTo(url) }));
vi.mock("../api/client", () => ({
  invitesApi: { accept: (code: string) => accept(code) },
  authApi: { oidcRegister: (...args: Parameters<typeof oidcRegister>) => oidcRegister(...args) },
}));

const VALIDA = "Clave-Ficticia-1";

const renderPage = () => render(<MemoryRouter><RegisterPage /></MemoryRouter>);
const renderInvite = () =>
  render(
    <MemoryRouter initialEntries={["/invite/codigo-ficticio"]}>
      <Routes><Route path="/invite/:code" element={<InvitePage />} /></Routes>
    </MemoryRouter>,
  );
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const expectNoUnbackedContent = () => expect(document.body.textContent).not.toMatch(/¿La olvidaste\?|Privacidad|Términos/);
const field = () => screen.getByLabelText("Contraseña") as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Crear cuenta" }));
const rules = () => within(screen.getByRole("list", { name: "Requisitos de la contraseña" })).getAllByRole("listitem").map((item) => item.textContent);

beforeEach(() => {
  register.mockReset();
  register.mockResolvedValue(undefined);
  login.mockReset();
  accept.mockReset();
  goTo.mockReset();
  oidcRegister.mockReset();
  oidcRegister.mockResolvedValue(undefined);
  retryMode.mockReset();
  status = "anonymous";
  mode = undefined;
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
    renderInvite();
    expect(title()).toBe("Te han invitado a Cotorra.");
    expectNoUnbackedContent();
    expect(screen.getByLabelText("Repite la contraseña")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mostrar contraseña" })).toBeTruthy();
    const code = screen.getByLabelText("Código de invitación") as HTMLInputElement;
    expect(code.value).toBe("codigo-ficticio");
    // El texto explica cuándo se puede dejar vacío; el campo no es obligatorio (primera cuenta).
    expect(document.getElementById(code.getAttribute("aria-describedby")!)?.textContent).toMatch(/Solo la primera cuenta/);
    expect(code.required).toBe(false);
  });
});

describe("marco de las pantallas de acceso", () => {
  it("el registro lleva su titular y nada sin funcionalidad detrás", () => {
    renderPage();
    expect(title()).toBe("Únete a la conversación.");
    expectNoUnbackedContent();
  });

  it("el login tiene el ojo, sin barra ni lista de requisitos", () => {
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    expect(title()).toBe("Vuelve a la conversación.");
    expectNoUnbackedContent();
    const toggle = screen.getByRole("button", { name: "Mostrar contraseña" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(field().type).toBe("text");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("list", { name: "Requisitos de la contraseña" })).toBeNull();
    expect(screen.queryByText(/Seguridad de la contraseña/)).toBeNull();
    expect(login).not.toHaveBeenCalled();
  });

  it("el login muestra «Entrando…» y no deja repetir el envío mientras espera", () => {
    login.mockReturnValue(new Promise(() => {}));
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    type("Correo electrónico", "usuario@example.com");
    type("Contraseña", VALIDA);
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect((screen.getByRole("button", { name: "Entrando…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(login).toHaveBeenCalledWith("usuario@example.com", VALIDA);
  });

  it("el login vuelve a «Entrar» y muestra el error si falla", async () => {
    login.mockRejectedValue(new ApiError(401, "Error", "Credenciales no válidas."));
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Credenciales no válidas.");
    expect(screen.getByRole("button", { name: "Entrar" })).toBeTruthy();
  });

  it("el error de invitación usa el mismo marco", async () => {
    status = "authenticated";
    accept.mockRejectedValue(new ApiError(403, "Error", "x"));
    renderInvite();
    expect((await screen.findByRole("alert")).textContent).toContain("vetado");
    expect(title()).toBe("Te han invitado a Cotorra.");
    expectNoUnbackedContent();
  });
});

describe("modo oidc", () => {
  const renderAt = (path: string, element = <LoginPage />, state?: unknown) =>
    render(<MemoryRouter initialEntries={[{ pathname: path.split("?")[0]!, search: path.includes("?") ? `?${path.split("?")[1]}` : "", state }]}>{element}</MemoryRouter>);

  beforeEach(() => {
    mode = "oidc";
  });

  it("el login no tiene campos de contraseña y «Entrar» navega al inicio del flujo con el destino codificado", () => {
    renderAt("/login", <LoginPage />, { from: "/servers/abc?x=1" });
    expect(title()).toBe("Vuelve a la conversación.");
    expectNoUnbackedContent();
    expect(screen.queryByLabelText("Contraseña")).toBeNull();
    expect(screen.queryByLabelText("Correo electrónico")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mostrar contraseña" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(goTo).toHaveBeenCalledExactlyOnceWith("/api/auth/oidc/start?returnTo=%2Fservers%2Fabc%3Fx%3D1");
    expect(login).not.toHaveBeenCalled();
  });

  it("sin interacción no navega sola a Keycloak", () => {
    vi.useFakeTimers();
    try {
      renderAt("/login");
      vi.advanceTimersByTime(10_000);
      expect(goTo).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Entrar" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("?error=invite_required muestra el aviso con role=alert y enlaza a /register", () => {
    renderAt("/login?error=invite_required");
    expect(screen.getByRole("alert").textContent).toMatch(/necesitas una invitación/);
    expect(screen.getByRole("link", { name: "Introducir mi código de invitación" }).getAttribute("href")).toBe("/register");
  });

  it.each([
    ["invite_required", /invitación/], ["account_conflict", /Ya existe una cuenta/], ["account_unavailable", /no está disponible/],
    ["oidc", /No se ha podido completar/], ["session", /sesión ha caducado/], ["mfa_required", /segundo factor/], ["inventado", /No se ha podido iniciar sesión/],
  ])("el error %s tiene su texto", (code, texto) => {
    renderAt(`/login?error=${code}`);
    expect(screen.getByRole("alert").textContent).toMatch(texto);
  });

  it("sin ?error= no hay alerta", () => {
    renderAt("/login");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("con sesión abierta no muestra el botón: vuelve al destino", () => {
    status = "authenticated";
    renderAt("/login", <Routes><Route path="/login" element={<LoginPage />} /><Route path="/" element={<p>Inicio</p>} /></Routes>);
    expect(screen.getByText("Inicio")).toBeTruthy();
  });

  it("mientras no se conoce el modo muestra «Cargando…» y no el formulario de contraseña", () => {
    mode = "loading";
    renderAt("/login");
    expect(screen.getByRole("status").textContent).toBe("Cargando…");
    expect(screen.queryByLabelText("Contraseña")).toBeNull();
    expect(screen.queryByRole("button", { name: "Entrar" })).toBeNull();
  });

  it("si el modo no se pudo pedir ofrece reintentar", () => {
    mode = "error";
    renderAt("/login");
    expect(screen.getByRole("alert").textContent).toMatch(/No se pudo conectar/);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(retryMode).toHaveBeenCalledTimes(1);
    expect(goTo).not.toHaveBeenCalled();
  });

  const fill = (code?: string) => {
    type("Correo electrónico", "  usuario@example.com ");
    type("Nombre visible", "Usuario Ficticio");
    type("Contraseña", VALIDA);
    type("Repite la contraseña", VALIDA);
    if (code !== undefined) type("Código de invitación", code);
  };

  it("el registro usa el formulario completo con indicador, ojo y repetición", () => {
    renderAt("/register", <RegisterPage />);
    expect(title()).toBe("Únete a la conversación.");
    expect(screen.getByLabelText("Repite la contraseña")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mostrar contraseña" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Requisitos de la contraseña" })).toBeTruthy();
    expect(screen.getByText(/activarás un segundo factor/)).toBeTruthy();
  });

  it("al crear la cuenta llama a la API sin sesión y sigue a Keycloak con el correo como pista y el destino", async () => {
    renderAt("/register", <RegisterPage />);
    fill("  codigo-ficticio  ");
    submit();
    await waitFor(() => expect(goTo).toHaveBeenCalledOnce());
    expect(oidcRegister).toHaveBeenCalledExactlyOnceWith("usuario@example.com", "Usuario Ficticio", VALIDA, "codigo-ficticio");
    expect(register).not.toHaveBeenCalled();
    expect(goTo).toHaveBeenCalledExactlyOnceWith("/api/auth/oidc/start?returnTo=%2F&login_hint=usuario%40example.com");
  });

  it("el primer usuario puede registrarse sin código", async () => {
    renderAt("/register", <RegisterPage />);
    fill();
    submit();
    await waitFor(() => expect(oidcRegister).toHaveBeenCalledWith("usuario@example.com", "Usuario Ficticio", VALIDA, ""));
    expect(goTo).toHaveBeenCalledOnce();
  });

  it("no llama a la API si la contraseña no cumple o la repetición no coincide", () => {
    renderAt("/register", <RegisterPage />);
    type("Contraseña", "corta");
    type("Repite la contraseña", "otra");
    submit();
    expect(screen.getByText(PASSWORD_POLICY_ERROR)).toBeTruthy();
    expect(screen.getByText("Las contraseñas no coinciden.")).toBeTruthy();
    expect(oidcRegister).not.toHaveBeenCalled();
    expect(goTo).not.toHaveBeenCalled();
  });

  it.each([
    [new ApiError(403, "Prohibido", "El registro está cerrado: se necesita una invitación válida."), /registro está cerrado/],
    [new ApiError(409, "Conflicto", "No se pudo completar el registro con esos datos."), /No se pudo completar/],
    [new ApiError(503, "Servicio no disponible", "No se pudo crear la cuenta ahora."), /No se pudo crear la cuenta/],
  ])("un %s se muestra como texto y no navega", async (failure, texto) => {
    oidcRegister.mockRejectedValue(failure);
    renderAt("/register", <RegisterPage />);
    fill("codigo");
    submit();
    expect((await screen.findByRole("alert")).textContent).toMatch(texto);
    expect(goTo).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Crear cuenta" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("los errores por campo de la API salen en su campo", async () => {
    oidcRegister.mockRejectedValue(new ApiError(400, "Error", "x", {
      email: ["El correo no es válido."], displayName: ["Debe tener entre 1 y 32 caracteres."], password: ["Rechazada por el servidor."], inviteCode: ["El código de invitación no es válido."],
    }));
    renderAt("/register", <RegisterPage />);
    fill("codigo");
    submit();
    for (const text of ["El correo no es válido.", "Debe tener entre 1 y 32 caracteres.", "Rechazada por el servidor.", "El código de invitación no es válido."])
      expect(await screen.findByText(text)).toBeTruthy();
    expect(goTo).not.toHaveBeenCalled();
  });

  it("no deja enviar dos veces mientras espera y no deja la contraseña en la URL", async () => {
    let finish: () => void = () => undefined;
    oidcRegister.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    renderAt("/register", <RegisterPage />);
    fill();
    submit();
    const button = await screen.findByRole("button", { name: "Creando…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    finish();
    await waitFor(() => expect(goTo).toHaveBeenCalledOnce());
    expect(goTo.mock.calls[0]![0]).not.toContain("Clave");
  });

  it("?error=invite_invalid en /register se muestra como alerta", () => {
    renderAt("/register?error=invite_invalid", <RegisterPage />);
    expect(screen.getByRole("alert").textContent).toMatch(/no es válida/);
  });

  it("la invitación sin sesión ofrece «Crear cuenta» y «Ya tengo cuenta», que vuelven a la invitación", async () => {
    render(
      <MemoryRouter initialEntries={["/invite/codigo%20raro"]}>
        <Routes><Route path="/invite/:code" element={<InvitePage />} /></Routes>
      </MemoryRouter>,
    );
    expect(title()).toBe("Te han invitado a Cotorra.");
    expectNoUnbackedContent();
    fireEvent.click(screen.getByRole("button", { name: "Ya tengo cuenta" }));
    expect(goTo).toHaveBeenLastCalledWith("/api/auth/oidc/start?returnTo=%2Finvite%2Fcodigo%2520raro&intent=login");
    expect(goTo).toHaveBeenCalledOnce();

    // «Crear cuenta» abre el formulario completo con el código relleno y, al terminar, vuelve a la invitación.
    fireEvent.click(screen.getByRole("button", { name: "Crear cuenta" }));
    expect((screen.getByLabelText("Código de invitación") as HTMLInputElement).value).toBe("codigo raro");
    expect(screen.getByLabelText("Repite la contraseña")).toBeTruthy();
    fill();
    submit();
    await waitFor(() => expect(goTo).toHaveBeenCalledTimes(2));
    expect(oidcRegister).toHaveBeenCalledExactlyOnceWith("usuario@example.com", "Usuario Ficticio", VALIDA, "codigo raro");
    expect(goTo).toHaveBeenLastCalledWith("/api/auth/oidc/start?returnTo=%2Finvite%2Fcodigo%2520raro&login_hint=usuario%40example.com");
  });

  it("la invitación con sesión sigue aceptándose como siempre", async () => {
    status = "authenticated";
    accept.mockRejectedValue(new ApiError(403, "Error", "x"));
    renderInvite();
    expect((await screen.findByRole("alert")).textContent).toContain("vetado");
    expect(goTo).not.toHaveBeenCalled();
  });
});

describe("modos local y dual", () => {
  it.each(["local", "dual"])("con el modo %s el login sigue pidiendo correo y contraseña", (valor) => {
    mode = valor;
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    expect(field()).toBeTruthy();
    expect(screen.getByLabelText("Correo electrónico")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(goTo).not.toHaveBeenCalled();
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("el registro sigue pidiendo contraseña y repetición", () => {
    mode = "local";
    renderPage();
    expect(screen.getByLabelText("Repite la contraseña")).toBeTruthy();
  });
});
