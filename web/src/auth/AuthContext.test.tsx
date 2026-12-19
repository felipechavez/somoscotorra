import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAccessToken, resetSessionForTests } from "../api/session";
import { createRefreshServer, json, removeLocks } from "../testing/fakeApi";
import { clearAvatarCache } from "../profile/avatarCache";
import { AuthProvider, useAuth } from "./AuthContext";

vi.mock("../profile/avatarCache", () => ({ clearAvatarCache: vi.fn() }));

function Probe() {
  const { status, user } = useAuth();
  return <p>{status}:{user?.displayName ?? "-"}</p>;
}

describe("AuthProvider", () => {
  beforeEach(() => {
    resetSessionForTests();
    removeLocks();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("restaura la sesión con un único refresh aunque StrictMode duplique el efecto", async () => {
    const { state, handler } = createRefreshServer();
    vi.stubGlobal("fetch", handler);

    render(<StrictMode><AuthProvider><Probe /></AuthProvider></StrictMode>);

    await waitFor(() => expect(screen.getByText("authenticated:Ana")).toBeTruthy());
    expect(state.refreshCalls).toBe(1);
    expect(state.revoked).toBe(false);
  });

  function LogoutProbe() {
    const { status, logout } = useAuth();
    const [error, setError] = useState("");
    return (
      <>
        <p>{status}</p>
        <button type="button" onClick={() => { logout().catch((e: Error) => setError(e.message)); }}>Salir</button>
        <p>{error}</p>
      </>
    );
  }

  /** Refresh correcto y logout con la respuesta que se indique (una función que lanza simula la red caída). */
  function serverWithLogout(logout: () => Response) {
    const { handler } = createRefreshServer();
    return vi.fn(async (input: RequestInfo | URL) =>
      String(input) === "/api/auth/logout" ? logout() : handler(input));
  }

  it("si el logout falla por red mantiene la sesión y avisa en español", async () => {
    vi.stubGlobal("fetch", serverWithLogout(() => { throw new TypeError("Failed to fetch"); }));
    render(<AuthProvider><LogoutProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("authenticated")).toBeTruthy());

    fireEvent.click(screen.getByText("Salir"));

    await waitFor(() => expect(screen.getByText("No se pudo conectar con el servidor.")).toBeTruthy());
    expect(screen.getByText("authenticated")).toBeTruthy();
    expect(getAccessToken()).not.toBeNull();
  });

  it("si el logout devuelve 5xx mantiene la sesión", async () => {
    vi.stubGlobal("fetch", serverWithLogout(() => json({ title: "Error" }, 503)));
    render(<AuthProvider><LogoutProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("authenticated")).toBeTruthy());

    fireEvent.click(screen.getByText("Salir"));

    await waitFor(() => expect(screen.getByText("Error del servidor. Inténtalo más tarde.")).toBeTruthy());
    expect(screen.getByText("authenticated")).toBeTruthy();
  });

  it.each([204, 401])("si el logout responde %i limpia la sesión", async (status) => {
    vi.stubGlobal("fetch", serverWithLogout(() => (status === 204 ? new Response(null, { status }) : json({ title: "No autorizado" }, status))));
    render(<AuthProvider><LogoutProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("authenticated")).toBeTruthy());

    fireEvent.click(screen.getByText("Salir"));

    await waitFor(() => expect(screen.getByText("anonymous")).toBeTruthy());
    expect(getAccessToken()).toBeNull();
  });

  /**
   * Anota el estado en pantalla en cada vaciado de la caché. Se vacía en un efecto, que puede ir por detrás del DOM:
   * hay que esperar la llamada, y la lista delata además cualquier vaciado anterior a quedar anónimo.
   */
  function recordCacheClears() {
    const statuses: string[] = [];
    vi.mocked(clearAvatarCache).mockClear().mockImplementation(() => {
      statuses.push(document.querySelector("p")?.textContent?.split("|")[0] ?? "");
    });
    return statuses;
  }

  it("vacía la caché de avatares al pasar a anónimo (logout) y no antes", async () => {
    vi.stubGlobal("fetch", serverWithLogout(() => new Response(null, { status: 204 })));
    const clears = recordCacheClears();
    render(<AuthProvider><LogoutProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("authenticated")).toBeTruthy());
    expect(clearAvatarCache).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Salir"));

    await waitFor(() => expect(clears).toEqual(["anonymous"]));
  });

  it.each([
    ["Cerrar todas", "/api/auth/logout-all"],
    ["Borrar", "/api/auth/delete-account"],
  ])("«%s» vacía la caché de avatares", async (label, path) => {
    vi.stubGlobal("fetch", serverWithAccount(path, () => new Response(null, { status: 204 })));
    const clears = recordCacheClears();
    render(<AuthProvider><AccountProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText(/^authenticated\|/)).toBeTruthy());
    expect(clearAvatarCache).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText(label));

    await waitFor(() => expect(clears).toEqual(["anonymous"]));
  });

  it("vacía la caché de avatares cuando se pierde la sesión (restauración fallida)", async () => {
    const { state, handler } = createRefreshServer();
    state.revoked = true;
    vi.stubGlobal("fetch", handler);
    vi.mocked(clearAvatarCache).mockClear();
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("anonymous:-")).toBeTruthy());
    // El vaciado va en un efecto, que puede ejecutarse después de que el DOM ya muestre el estado.
    await waitFor(() => expect(clearAvatarCache).toHaveBeenCalled());
  });

  it("queda anónimo si no hay sesión que restaurar", async () => {
    const { state, handler } = createRefreshServer();
    state.revoked = true;
    vi.stubGlobal("fetch", handler);

    render(<StrictMode><AuthProvider><Probe /></AuthProvider></StrictMode>);

    await waitFor(() => expect(screen.getByText("anonymous:-")).toBeTruthy());
    expect(state.refreshCalls).toBe(1);
  });

  function AccountProbe() {
    const { status, user, updateUser, logoutAll, deleteAccount } = useAuth();
    const [error, setError] = useState("");
    return (
      <>
        <p>{status}|{user?.displayName}|{user?.email}|{String(user?.avatarId)}</p>
        <button type="button" onClick={() => updateUser({ displayName: "Ana Nueva", avatarId: "av1" })}>Evento</button>
        <button type="button" onClick={() => { logoutAll().catch((e: Error) => setError(e.message)); }}>Cerrar todas</button>
        <button type="button" onClick={() => { deleteAccount("clave-ficticia-1", "ELIMINAR").catch((e: Error) => setError(e.message)); }}>Borrar</button>
        <p>{error}</p>
      </>
    );
  }

  /** Refresh correcto y una respuesta para el endpoint de cuenta que se indique. */
  function serverWithAccount(path: string, response: () => Response) {
    const { handler } = createRefreshServer();
    return vi.fn(async (input: RequestInfo | URL) => (String(input) === path ? response() : handler(input)));
  }

  it("updateUser fusiona solo nombre y avatar y conserva el correo", async () => {
    const { handler } = createRefreshServer();
    vi.stubGlobal("fetch", handler);
    render(<AuthProvider><AccountProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("authenticated|Ana|ana@example.com|null")).toBeTruthy());

    fireEvent.click(screen.getByText("Evento"));

    expect(screen.getByText("authenticated|Ana Nueva|ana@example.com|av1")).toBeTruthy();
  });

  it.each([
    ["Cerrar todas", "/api/auth/logout-all"],
    ["Borrar", "/api/auth/delete-account"],
  ])("«%s» limpia la sesión local al terminar", async (label, path) => {
    vi.stubGlobal("fetch", serverWithAccount(path, () => new Response(null, { status: 204 })));
    render(<AuthProvider><AccountProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText(/^authenticated\|/)).toBeTruthy());

    fireEvent.click(screen.getByText(label));

    await waitFor(() => expect(screen.getByText(/^anonymous\|/)).toBeTruthy());
    expect(getAccessToken()).toBeNull();
  });

  it("si el borrado es rechazado (400) la sesión se mantiene y el error llega a quien llama", async () => {
    vi.stubGlobal("fetch", serverWithAccount("/api/auth/delete-account", () => json({ title: "Petición no válida", detail: "Contraseña incorrecta." }, 400)));
    render(<AuthProvider><AccountProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText(/^authenticated\|/)).toBeTruthy());

    fireEvent.click(screen.getByText("Borrar"));

    await waitFor(() => expect(screen.getByText("Contraseña incorrecta.")).toBeTruthy());
    expect(screen.getByText(/^authenticated\|/)).toBeTruthy();
    expect(getAccessToken()).not.toBeNull();
  });
});

describe("modo de autenticación", () => {
  beforeEach(() => {
    resetSessionForTests();
    removeLocks();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function ModeProbe() {
    const { mode, retryMode } = useAuth();
    return (
      <>
        <p>modo:{mode}</p>
        <button type="button" onClick={retryMode}>Reintentar</button>
      </>
    );
  }

  /** Refresh correcto y las respuestas que se indiquen, una por petición, para `/api/auth/options`. */
  function serverWithOptions(answers: (() => Response)[]) {
    const { handler } = createRefreshServer();
    const options = vi.fn(() => (answers.length > 1 ? answers.shift()! : answers[0]!)());
    const fetcher = vi.fn(async (input: RequestInfo | URL) => (String(input) === "/api/auth/options" ? options() : handler(input)));
    return { fetcher, options };
  }

  it.each(["local", "dual", "oidc"])("pide el modo al cargar y lo expone (%s)", async (mode) => {
    const { fetcher, options } = serverWithOptions([() => json({ mode })]);
    vi.stubGlobal("fetch", fetcher);
    render(<AuthProvider><ModeProbe /></AuthProvider>);
    expect(screen.getByText("modo:loading")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(`modo:${mode}`)).toBeTruthy());
    expect(options).toHaveBeenCalledTimes(1);
  });

  it("si falla lo reintenta una vez y sigue sin error", async () => {
    const { fetcher, options } = serverWithOptions([() => json({ title: "Error" }, 503), () => json({ mode: "oidc" })]);
    vi.stubGlobal("fetch", fetcher);
    render(<AuthProvider><ModeProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("modo:oidc")).toBeTruthy());
    expect(options).toHaveBeenCalledTimes(2);
  });

  it("si vuelve a fallar queda en error y «Reintentar» lo pide de nuevo", async () => {
    const { fetcher, options } = serverWithOptions([() => json({ title: "Error" }, 503)]);
    vi.stubGlobal("fetch", fetcher);
    render(<AuthProvider><ModeProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("modo:error")).toBeTruthy());
    expect(options).toHaveBeenCalledTimes(2);

    options.mockImplementation(() => json({ mode: "local" }));
    fireEvent.click(screen.getByText("Reintentar"));
    expect(screen.getByText("modo:loading")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("modo:local")).toBeTruthy());
    expect(options).toHaveBeenCalledTimes(3);
  });

  it("un modo desconocido es un error: no se adivinan las pantallas", async () => {
    const { fetcher } = serverWithOptions([() => json({ mode: "otro" })]);
    vi.stubGlobal("fetch", fetcher);
    render(<AuthProvider><ModeProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("modo:error")).toBeTruthy());
  });
});
