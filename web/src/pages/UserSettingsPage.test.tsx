import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "@testing-library/react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { MemoryRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountSection } from "../account/AccountSection";
import { DangerZoneSection } from "../account/DangerZoneSection";
import { NotificationsSection } from "../account/NotificationsSection";
import { SessionsSection } from "../account/SessionsSection";
import { VoiceSection } from "../account/VoiceSection";
import { accountApi } from "../api/client";
import { ApiError } from "../api/errors";
import { resetSessionForTests, setAccessToken } from "../api/session";
import type { Server } from "../api/types";
import { ServersContext } from "./ServersContext";
import { UserSettingsPage } from "./UserSettingsPage";
import { noiseSettings } from "../voice/noise/settings";
import { startMicTest } from "../voice/noise/micTest";

const flags = { desktop: false };
const updateUser = vi.fn();
const logoutAll = vi.fn(async () => undefined);
const deleteAccount = vi.fn<(password: string, confirmation: string) => Promise<void>>(async () => undefined);
const setDevice = vi.fn();
const requestNotifications = vi.fn();
const voice = {
  session: null as unknown,
  listeners: new Set<() => void>(),
  /** Cambia la sesión y avisa a los componentes (para simular entrar a una llamada). */
  set(next: unknown) {
    voice.session = next;
    voice.listeners.forEach((l) => l());
  },
};
const noLevel = { type: "level", level: -100, open: false };
const unread = { notificationPermission: "default" as string };
const goTo = vi.fn<(url: string) => void>();
// Sin `mode` las secciones se comportan como en local; con `oidc`, como con Keycloak.
const auth = { user: { id: "u1", displayName: "Usuario Ficticio", email: "usuario@example.com", avatarId: null as string | null }, mode: undefined as string | undefined };

vi.mock("../desktop", () => ({ isDesktop: () => flags.desktop }));
vi.mock("../desktop/DesktopSection", () => ({ DesktopSection: () => <div data-testid="desktop-settings" /> }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: auth.user, updateUser, logoutAll, deleteAccount, mode: auth.mode }),
}));
vi.mock("../auth/oidc", async (importOriginal) => ({ ...(await importOriginal<typeof import("../auth/oidc")>()), goTo: (url: string) => goTo(url) }));
vi.mock("../voice/VoiceContext", () => ({
  useVoice: () => ({
    session: useSyncExternalStore((l) => (voice.listeners.add(l), () => voice.listeners.delete(l)), () => voice.session),
    setDevice,
    subscribeNoiseLevel: () => () => undefined,
    getNoiseLevel: () => noLevel,
  }),
}));
vi.mock("../voice/noise/micTest", async (original) => ({ ...(await original<typeof import("../voice/noise/micTest")>()), startMicTest: vi.fn() }));
vi.mock("../chat/UnreadContext", () => ({ useUnread: () => ({ notificationPermission: unread.notificationPermission, requestNotifications }) }));
vi.mock("livekit-client", () => ({
  Room: {
    getLocalDevices: vi.fn(async (kind: string) =>
      kind === "audioinput"
        ? [{ deviceId: "mic1", label: "Micrófono ficticio" }, { deviceId: "mic2", label: "Micrófono dos" }]
        : [{ deviceId: "spk1", label: "Altavoz ficticio" }]),
  },
}));
vi.mock("../api/client", () => ({
  accountApi: {
    updateProfile: vi.fn(), changeEmail: vi.fn(), changePassword: vi.fn(), uploadAvatar: vi.fn(), removeAvatar: vi.fn(),
  },
}));

const server = (id: string, name: string, role: Server["role"]): Server => ({ id, name, role, createdAt: "2026-01-01T00:00:00Z" });
const refresh = vi.fn();

let setLive: (servers: Server[]) => void = () => undefined;

function Servers({ initial, children }: { initial: Server[]; children: ReactNode }) {
  const [servers, set] = useState(initial);
  useEffect(() => {
    setLive = set;
  }, [set]);
  return <ServersContext value={{ servers, refresh, upsert: vi.fn(), remove: vi.fn() }}>{children}</ServersContext>;
}

function Where() {
  const { pathname, search } = useLocation();
  return <span data-testid="donde">{pathname}{search}</span>;
}

function renderAt(path: string, servers: Server[] = []) {
  return render(
    <Servers initial={servers}>
      <MemoryRouter initialEntries={[path]}>
        <Where />
        <Routes>
          <Route path="/login" element={<p>Login</p>} />
          <Route path="/settings" element={<UserSettingsPage />}>
            <Route index element={<Navigate to="account" replace />} />
            <Route path="account" element={<AccountSection />} />
            <Route path="voice" element={<VoiceSection />} />
            {flags.desktop && <Route path="desktop" element={<div data-testid="desktop-settings" />} />}
            <Route path="notifications" element={<NotificationsSection />} />
            <Route path="sessions" element={<SessionsSection />} />
            <Route path="danger" element={<DangerZoneSection />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </Servers>,
  );
}

beforeEach(() => {
  flags.desktop = false;
  voice.session = null;
  noiseSettings.setEnabled(true);
  noiseSettings.setThreshold(-50);
  vi.mocked(startMicTest).mockReset();
  unread.notificationPermission = "default";
  auth.user = { id: "u1", displayName: "Usuario Ficticio", email: "usuario@example.com", avatarId: null };
  auth.mode = undefined;
  resetSessionForTests();
  for (const fn of [updateUser, logoutAll, deleteAccount, setDevice, requestNotifications, refresh, goTo]) fn.mockClear();
  for (const fn of Object.values(accountApi)) (fn as ReturnType<typeof vi.fn>).mockReset();
  localStorage.clear();
});
afterEach(cleanup);

describe("menú de la configuración de usuario", () => {
  it("/settings abre Mi cuenta y el menú marca la sección con aria-current", () => {
    renderAt("/settings");
    const nav = screen.getByRole("navigation", { name: "Secciones de configuración" });
    expect(screen.getByRole("heading", { level: 1, name: "Configuración de usuario" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Mi cuenta" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Voz y audio" }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("heading", { name: "Mi cuenta" })).toBeTruthy();
    expect(within(nav).queryByText(/Ajustes/)).toBeNull();
  });

  it("en el navegador no hay «Escritorio»; en escritorio sí, y su ruta muestra desktop-settings", () => {
    renderAt("/settings");
    expect(screen.queryByRole("link", { name: "Escritorio" })).toBeNull();
    cleanup();
    flags.desktop = true;
    renderAt("/settings/desktop");
    expect(screen.getByRole("link", { name: "Escritorio" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("desktop-settings")).toBeTruthy();
  });
});

describe("Mi cuenta", () => {
  it("guarda el nombre y aplica la respuesta completa al contexto", async () => {
    const updated = { ...auth.user, displayName: "Nombre Nuevo" };
    vi.mocked(accountApi.updateProfile).mockResolvedValue(updated);
    renderAt("/settings/account");

    fireEvent.change(screen.getByLabelText("Nombre visible"), { target: { value: "Nombre Nuevo" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar nombre" }));

    await waitFor(() => expect(updateUser).toHaveBeenCalledWith(updated));
    expect(accountApi.updateProfile).toHaveBeenCalledWith("Nombre Nuevo");
  });

  it("un error de campo se muestra en su campo", async () => {
    vi.mocked(accountApi.updateProfile).mockRejectedValue(new ApiError(400, "Error", "Inválido", { displayName: ["Nombre demasiado largo."] }));
    renderAt("/settings/account");
    fireEvent.click(screen.getByRole("button", { name: "Guardar nombre" }));
    expect(await screen.findByText("Nombre demasiado largo.")).toBeTruthy();
  });

  it("el correo ya usado (409) se muestra como mensaje general", async () => {
    vi.mocked(accountApi.changeEmail).mockRejectedValue(new ApiError(409, "Conflicto", "No se pudo usar ese correo."));
    renderAt("/settings/account");
    fireEvent.change(screen.getByLabelText("Confirma con tu contraseña"), { target: { value: "clave-ficticia-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar correo" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No se pudo usar ese correo.");
  });

  it("una contraseña actual errónea (400) se muestra en el campo y no cierra la sesión", async () => {
    vi.mocked(accountApi.changePassword).mockRejectedValue(new ApiError(400, "Error", "x", { currentPassword: ["La contraseña actual no es correcta."] }));
    renderAt("/settings/account");
    fireEvent.change(screen.getByLabelText("Contraseña actual"), { target: { value: "mala" } });
    fireEvent.change(screen.getByLabelText("Contraseña nueva"), { target: { value: "Clave-Nueva-Ficticia-1" } });
    fireEvent.change(screen.getByLabelText("Repite la contraseña nueva"), { target: { value: "Clave-Nueva-Ficticia-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Cambiar contraseña" }));
    expect(await screen.findByText("La contraseña actual no es correcta.")).toBeTruthy();
    expect(logoutAll).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("una confirmación distinta no hace ninguna petición", () => {
    renderAt("/settings/account");
    fireEvent.change(screen.getByLabelText("Contraseña nueva"), { target: { value: "Clave-Nueva-Ficticia-1" } });
    fireEvent.change(screen.getByLabelText("Repite la contraseña nueva"), { target: { value: "otra" } });
    fireEvent.click(screen.getByRole("button", { name: "Cambiar contraseña" }));
    expect(screen.getByText("Las contraseñas no coinciden.")).toBeTruthy();
    expect(accountApi.changePassword).not.toHaveBeenCalled();
  });

  it("una contraseña nueva que no cumple los requisitos no hace ninguna petición", () => {
    renderAt("/settings/account");
    fireEvent.change(screen.getByLabelText("Contraseña nueva"), { target: { value: "sin-mayusculas-1" } });
    fireEvent.change(screen.getByLabelText("Repite la contraseña nueva"), { target: { value: "sin-mayusculas-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Cambiar contraseña" }));
    expect(screen.getByText(/no cumple los requisitos/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mostrar contraseña" })).toBeTruthy();
    expect(accountApi.changePassword).not.toHaveBeenCalled();
  });

  it("un cambio de contraseña correcto actualiza el usuario y avisa", async () => {
    vi.mocked(accountApi.changePassword).mockResolvedValue({ accessToken: "t", expiresIn: 900, user: auth.user });
    renderAt("/settings/account");
    fireEvent.change(screen.getByLabelText("Contraseña actual"), { target: { value: "clave-actual-ficticia" } });
    fireEvent.change(screen.getByLabelText("Contraseña nueva"), { target: { value: "Clave-Nueva-Ficticia-1" } });
    fireEvent.change(screen.getByLabelText("Repite la contraseña nueva"), { target: { value: "Clave-Nueva-Ficticia-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Cambiar contraseña" }));
    expect(await screen.findByText(/Contraseña cambiada/)).toBeTruthy();
    expect(updateUser).toHaveBeenCalledWith(auth.user);
  });

  it("«Quitar avatar» solo aparece con avatar y llama a la API", async () => {
    renderAt("/settings/account");
    expect(screen.queryByRole("button", { name: "Quitar avatar" })).toBeNull();
    cleanup();
    auth.user = { ...auth.user, avatarId: "a1" };
    const without = { ...auth.user, avatarId: null };
    vi.mocked(accountApi.removeAvatar).mockResolvedValue(without);
    renderAt("/settings/account");
    fireEvent.click(screen.getByRole("button", { name: "Quitar avatar" }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith(without));
  });

  it("un archivo que no es imagen se rechaza en el cliente y no hace peticiones", async () => {
    renderAt("/settings/account");
    const input = screen.getByLabelText("Archivo de avatar");
    fireEvent.change(input, { target: { files: [new File(["x"], "nota.txt", { type: "text/plain" })] } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/no es una imagen/);
    expect(accountApi.uploadAvatar).not.toHaveBeenCalled();
  });
});

const mic = () => screen.getByRole("combobox", { name: "Micrófono" }) as HTMLButtonElement;

async function chooseMic(label: string) {
  await waitFor(() => expect(mic().disabled).toBe(false));
  fireEvent.click(mic());
  fireEvent.click(screen.getByRole("option", { name: label }));
}

describe("Voz y audio", () => {
  it("lista los dispositivos y guarda la elección con la clave del panel de voz", async () => {
    renderAt("/settings/voice");
    await chooseMic("Micrófono dos");
    expect(localStorage.getItem("somoscotorra.voice.input")).toBe("mic2");
    expect(setDevice).not.toHaveBeenCalled();
  });

  it("con una llamada activa aplica el cambio con setDevice", async () => {
    voice.session = { status: "connected", inputId: "mic1", outputId: "" };
    renderAt("/settings/voice");
    await waitFor(() => expect(mic().textContent).toBe("Micrófono ficticio"));
    await chooseMic("Micrófono dos");
    expect(setDevice).toHaveBeenCalledWith("audioinput", "mic2");
  });
});

describe("Voz y audio sin permiso", () => {
  it("sin etiquetas ni deviceId ofrece pedir acceso y vuelve a enumerar con permiso", async () => {
    const { Room } = await import("livekit-client");
    const spy = vi.mocked(Room.getLocalDevices);
    spy.mockResolvedValueOnce([{ deviceId: "", label: "" } as MediaDeviceInfo]);
    renderAt("/settings/voice");
    fireEvent.click(await screen.findByRole("button", { name: "Permitir acceso al micrófono" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith("audioinput", true));
    await chooseMic("Micrófono dos");
    expect(screen.queryByRole("button", { name: "Permitir acceso al micrófono" })).toBeNull();
  });

  it("si se deniega el permiso lo explica", async () => {
    const { Room } = await import("livekit-client");
    const spy = vi.mocked(Room.getLocalDevices);
    spy.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("denegado"));
    renderAt("/settings/voice");
    fireEvent.click(await screen.findByRole("button", { name: "Permitir acceso al micrófono" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se pudo acceder al micrófono/);
  });

  it("con llamada activa muestra el aviso de error de setDevice", async () => {
    voice.session = { status: "connected", inputId: "mic1", outputId: "", notice: "No se pudo usar ese dispositivo. Se mantiene el anterior." };
    renderAt("/settings/voice");
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se pudo usar ese dispositivo/);
  });
});

describe("Notificaciones", () => {
  it("con permiso por defecto ofrece el botón", () => {
    renderAt("/settings/notifications");
    fireEvent.click(screen.getByRole("button", { name: "Activar notificaciones" }));
    expect(requestNotifications).toHaveBeenCalledTimes(1);
  });

  it("con permiso concedido lo indica y no ofrece el botón", () => {
    unread.notificationPermission = "granted";
    renderAt("/settings/notifications");
    expect(screen.getByText(/están activadas/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Activar notificaciones" })).toBeNull();
  });

  it("con permiso denegado lo explica y no ofrece el botón", () => {
    unread.notificationPermission = "denied";
    renderAt("/settings/notifications");
    expect(screen.getByText(/Has bloqueado las notificaciones/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Activar notificaciones" })).toBeNull();
  });
});

describe("Sesiones", () => {
  it("pide confirmación antes de cerrar todas las sesiones", async () => {
    renderAt("/settings/sessions");
    fireEvent.click(screen.getByRole("button", { name: "Cerrar todas las sesiones" }));
    const dialog = await screen.findByRole("dialog");
    expect(logoutAll).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cerrar todas las sesiones" }));
    await waitFor(() => expect(logoutAll).toHaveBeenCalledTimes(1));
  });

  it("Cancelar no cierra nada", async () => {
    renderAt("/settings/sessions");
    fireEvent.click(screen.getByRole("button", { name: "Cerrar todas las sesiones" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(logoutAll).not.toHaveBeenCalled();
  });
});

describe("Zona de peligro", () => {
  it("con un servidor propio el botón está desactivado y hay enlaces a sus ajustes", () => {
    renderAt("/settings/danger", [server("s1", "Servidor ficticio", "Owner"), server("s2", "Ajeno", "Member")]);
    expect((screen.getByRole("button", { name: "Eliminar mi cuenta" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Servidor ficticio" }).getAttribute("href")).toBe("/servers/s1/settings");
    expect(screen.queryByRole("link", { name: "Ajeno" })).toBeNull();
  });

  it("sin servidores propios se habilita solo con la contraseña y ELIMINAR exacto", async () => {
    renderAt("/settings/danger", [server("s2", "Ajeno", "Member")]);
    const button = screen.getByRole("button", { name: "Eliminar mi cuenta" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "clave-ficticia-1" } });
    const confirmation = screen.getByLabelText("Escribe ELIMINAR para confirmar");
    for (const wrong of ["eliminar", " ELIMINAR", "ELIMINAR ", "ELIMINA"]) {
      fireEvent.change(confirmation, { target: { value: wrong } });
      expect(button.disabled).toBe(true);
    }
    fireEvent.change(confirmation, { target: { value: "ELIMINAR" } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(deleteAccount).toHaveBeenCalledWith("clave-ficticia-1", "ELIMINAR"));
  });

  it("un 409 recarga los servidores y muestra la lista devuelta sin cerrar la sesión", async () => {
    deleteAccount.mockRejectedValueOnce(new ApiError(409, "Conflicto", "Eres propietario.", {}, { servers: [{ id: "s9", name: "Servidor nuevo" }] }));
    // refresh() recarga la lista: aquí el servidor propio aparece tras la recarga.
    refresh.mockImplementationOnce(() => setLive([server("s9", "Servidor nuevo", "Owner")]));
    renderAt("/settings/danger", []);
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "clave-ficticia-1" } });
    fireEvent.change(screen.getByLabelText("Escribe ELIMINAR para confirmar"), { target: { value: "ELIMINAR" } });
    fireEvent.click(screen.getByRole("button", { name: "Eliminar mi cuenta" }));

    const link = await screen.findByRole("link", { name: "Servidor nuevo" });
    expect(link.getAttribute("href")).toBe("/servers/s9/settings");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Eliminar mi cuenta" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("Login")).toBeNull();
  });

  it("un 409 sin servidores válidos muestra un error y deja el botón desactivado", async () => {
    deleteAccount.mockRejectedValueOnce(new ApiError(409, "Conflicto", "Eres propietario."));
    renderAt("/settings/danger", []);
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "clave-ficticia-1" } });
    fireEvent.change(screen.getByLabelText("Escribe ELIMINAR para confirmar"), { target: { value: "ELIMINAR" } });
    fireEvent.click(screen.getByRole("button", { name: "Eliminar mi cuenta" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/propietario de algún servidor/);
    expect((screen.getByRole("button", { name: "Eliminar mi cuenta" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Supresión de ruido en Voz y audio", () => {
  const stop = vi.fn();
  const fakeTest = () => ({ setThreshold: vi.fn(), stop });
  beforeEach(() => stop.mockClear());

  it("muestra el interruptor activo por defecto, la sensibilidad con su valor en dB y el medidor", async () => {
    renderAt("/settings/voice");
    expect((screen.getByLabelText("Supresión de ruido") as HTMLInputElement).checked).toBe(true);
    const slider = screen.getByLabelText("Sensibilidad de entrada") as HTMLInputElement;
    expect(slider.value).toBe("-50");
    expect(slider.getAttribute("aria-valuetext")).toBe("-50 decibelios");
    expect(screen.getByRole("meter", { name: "Nivel de entrada" })).toBeTruthy();
    await waitFor(() => expect(mic().disabled).toBe(false));
  });

  it("apagar el interruptor guarda la preferencia, deshabilita la sensibilidad y lo explica", () => {
    renderAt("/settings/voice");
    fireEvent.click(screen.getByLabelText("Supresión de ruido"));
    expect(localStorage.getItem("somoscotorra.voice.noiseSuppression")).toBe("off");
    expect((screen.getByLabelText("Sensibilidad de entrada") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getAllByText(/actúa la del navegador/).length).toBeGreaterThan(0);
    expect((screen.getByRole("button", { name: "Probar micrófono" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("mover la sensibilidad guarda el umbral", () => {
    renderAt("/settings/voice");
    fireEvent.change(screen.getByLabelText("Sensibilidad de entrada"), { target: { value: "-35" } });
    expect(localStorage.getItem("somoscotorra.voice.gateThreshold")).toBe("-35");
    expect(screen.getByText("-35 dB")).toBeTruthy();
  });

  it("sin llamada, «Probar micrófono» usa el dispositivo guardado y el umbral, y se detiene a mano", async () => {
    localStorage.setItem("somoscotorra.voice.input", "mic2");
    vi.mocked(startMicTest).mockResolvedValue(fakeTest());
    renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    const detener = await screen.findByRole("button", { name: "Detener prueba" });
    expect(vi.mocked(startMicTest).mock.calls[0]![0]).toMatchObject({ deviceId: "mic2", threshold: -50 });
    fireEvent.click(detener);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Probar micrófono" })).toBeTruthy();
  });

  it("si se deniega el permiso lo explica y no deja la prueba en marcha", async () => {
    vi.mocked(startMicTest).mockRejectedValue(Object.assign(new Error("x"), { name: "NotAllowedError" }));
    renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se pudo acceder al micrófono/);
    expect(screen.getByRole("button", { name: "Probar micrófono" })).toBeTruthy();
  });

  it("si la supresión no funciona en el navegador, lo dice", async () => {
    vi.mocked(startMicTest).mockRejectedValue(new Error("compile"));
    renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se pudo medir el nivel/);
  });

  it("la captura de prueba termina al salir de la sección", async () => {
    vi.mocked(startMicTest).mockResolvedValue(fakeTest());
    const view = renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    await screen.findByRole("button", { name: "Detener prueba" });
    view.unmount();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("la captura de prueba termina al entrar a una llamada y el medidor usa la de la llamada", async () => {
    vi.mocked(startMicTest).mockResolvedValue(fakeTest());
    renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    await screen.findByRole("button", { name: "Detener prueba" });
    act(() => voice.set({ status: "connected", inputId: "mic1", outputId: "", muted: false, deafened: false, noiseFilter: "active" }));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /Probar micrófono|Detener prueba/ })).toBeNull();
    expect(screen.getByTestId("noise-meter-text").textContent).toMatch(/Se transmite|No se transmite/);
  });

  it("apagar y volver a encender con la prueba en marcha no la resucita: vuelve a «Probar micrófono» y el medidor queda en reposo", async () => {
    vi.mocked(startMicTest).mockResolvedValue(fakeTest());
    renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    await screen.findByRole("button", { name: "Detener prueba" });
    act(() => noiseSettings.setEnabled(false));
    expect(stop).toHaveBeenCalledTimes(1);
    act(() => noiseSettings.setEnabled(true));
    expect(screen.queryByRole("button", { name: "Detener prueba" })).toBeNull();
    const again = screen.getByRole("button", { name: "Probar micrófono" }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    expect(screen.getByTestId("noise-meter-text").textContent).toMatch(/Pulsa «Probar micrófono»/);
  });

  it("apagar y encender mientras arranca la prueba no deja el botón atascado y la captura tardía se cierra", async () => {
    let finish!: (test: ReturnType<typeof fakeTest>) => void;
    vi.mocked(startMicTest).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    expect((screen.getByRole("button", { name: "Probar micrófono" }) as HTMLButtonElement).disabled).toBe(true);
    act(() => noiseSettings.setEnabled(false));
    act(() => noiseSettings.setEnabled(true));
    expect((screen.getByRole("button", { name: "Probar micrófono" }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => finish(fakeTest()));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Detener prueba" })).toBeNull();
    expect((screen.getByRole("button", { name: "Probar micrófono" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("entrar y salir de una llamada sin desmontar la sección no resucita la prueba", async () => {
    vi.mocked(startMicTest).mockResolvedValue(fakeTest());
    renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    await screen.findByRole("button", { name: "Detener prueba" });
    act(() => voice.set({ status: "connected", inputId: "", outputId: "", muted: false, deafened: false, noiseFilter: "active" }));
    expect(stop).toHaveBeenCalledTimes(1);
    act(() => voice.set(null));
    expect(screen.queryByRole("button", { name: "Detener prueba" })).toBeNull();
    expect((screen.getByRole("button", { name: "Probar micrófono" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("si la prueba termina de arrancar tras salir, se cierra sin quedar abierta", async () => {
    let finish!: (test: ReturnType<typeof fakeTest>) => void;
    vi.mocked(startMicTest).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const view = renderAt("/settings/voice");
    fireEvent.click(screen.getByRole("button", { name: "Probar micrófono" }));
    view.unmount();
    await act(async () => finish(fakeTest()));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("en llamada y silenciado, el medidor indica que no hay señal", () => {
    voice.session = { status: "connected", inputId: "", outputId: "", muted: true, deafened: false, noiseFilter: "active" };
    renderAt("/settings/voice");
    expect(screen.getByTestId("noise-meter-text").textContent).toMatch(/silenciado/);
  });

  it("el aviso de fallo aparece en Configuración solo con la supresión fallida en una llamada viva", () => {
    voice.session = { status: "connected", inputId: "", outputId: "", muted: false, deafened: false, noiseFilter: "fallback" };
    renderAt("/settings/voice");
    expect(screen.getByTestId("noise-fallback").textContent).toBe("No se pudo activar la supresión de ruido: se usa la del navegador.");
    cleanup();
    voice.session = { status: "connected", inputId: "", outputId: "", muted: false, deafened: false, noiseFilter: "pending" };
    renderAt("/settings/voice");
    expect(screen.queryByTestId("noise-fallback")).toBeNull();
  });
});

/** JWT sin firma: la web solo lee `rat`. */
const reauthenticatedToken = (secondsAgo: number) =>
  setAccessToken(`cabecera.${btoa(JSON.stringify({ rat: Math.floor(Date.now() / 1000) - secondsAgo }))}.firma`);
const where = () => screen.getByTestId("donde").textContent;

describe("modo oidc: menú y Mi cuenta", () => {
  beforeEach(() => {
    auth.mode = "oidc";
  });

  it("el menú ofrece «Seguridad» solo en oidc", () => {
    renderAt("/settings/account");
    expect(screen.getByRole("link", { name: "Seguridad" })).toBeTruthy();
    cleanup();
    for (const mode of [undefined, "local", "dual"]) {
      auth.mode = mode;
      renderAt("/settings/account");
      expect(screen.queryByRole("link", { name: "Seguridad" })).toBeNull();
      cleanup();
    }
  });

  it("no hay formulario de contraseña: «Cambiar contraseña» lleva a Keycloak con la acción y el destino", () => {
    renderAt("/settings/account");
    expect(screen.queryByLabelText("Contraseña actual")).toBeNull();
    expect(screen.queryByLabelText("Contraseña nueva")).toBeNull();
    expect(screen.queryByLabelText("Confirma con tu contraseña")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cambiar contraseña" }));
    expect(goTo).toHaveBeenCalledExactlyOnceWith("/api/auth/oidc/start?returnTo=%2Fsettings%2Faccount&action=update_password");
    expect(accountApi.changePassword).not.toHaveBeenCalled();
  });

  it("?password=changed se anuncia y la URL queda limpia", async () => {
    renderAt("/settings/account?password=changed&otro=1");
    expect((await screen.findByRole("status")).textContent).toMatch(/Contraseña cambiada/);
    await waitFor(() => expect(where()).toBe("/settings/account?otro=1"));
    // El aviso sigue aunque la URL ya esté limpia.
    expect(screen.getByRole("status").textContent).toMatch(/Contraseña cambiada/);
  });

  it("?password=error es una alerta y ?password=cancelled, un aviso sin alerta", async () => {
    renderAt("/settings/account?password=error");
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se ha podido cambiar la contraseña/);
    cleanup();
    renderAt("/settings/account?password=cancelled");
    expect((await screen.findByRole("status")).textContent).toMatch(/cancelado/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sin `rat`: el correo muestra «Confirmar identidad», sin botón que envíe, y no hace ninguna petición", () => {
    renderAt("/settings/account");
    expect(screen.queryByRole("button", { name: "Guardar correo" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: "nuevo@example.com" } });
    fireEvent.submit(screen.getByLabelText("Correo electrónico").closest("form")!);
    expect(accountApi.changeEmail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar identidad" }));
    expect(goTo).toHaveBeenCalledExactlyOnceWith("/api/auth/oidc/start?returnTo=%2Fsettings%2Faccount&purpose=reauth");
  });

  it("con `rat` vigente guarda el correo sin contraseña", async () => {
    reauthenticatedToken(30);
    const updated = { ...auth.user, email: "nuevo@example.com" };
    vi.mocked(accountApi.changeEmail).mockResolvedValue(updated);
    renderAt("/settings/account");
    expect(screen.queryByRole("button", { name: "Confirmar identidad" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: "nuevo@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar correo" }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith(updated));
    expect(accountApi.changeEmail).toHaveBeenCalledExactlyOnceWith("nuevo@example.com", undefined);
    expect(await screen.findByText("Correo actualizado.")).toBeTruthy();
  });

  it("un 403 con `reauth` no cierra la sesión ni muestra error: vuelve a pedir la identidad", async () => {
    reauthenticatedToken(30);
    vi.mocked(accountApi.changeEmail).mockRejectedValue(new ApiError(403, "Prohibido", "Confirma tu identidad.", {}, { reauth: true }));
    renderAt("/settings/account");
    fireEvent.click(screen.getByRole("button", { name: "Guardar correo" }));
    expect(await screen.findByRole("button", { name: "Confirmar identidad" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Guardar correo" })).toBeNull();
    expect(logoutAll).not.toHaveBeenCalled();
  });

  it("cualquier otro error del correo se muestra como siempre", async () => {
    reauthenticatedToken(30);
    vi.mocked(accountApi.changeEmail).mockRejectedValue(new ApiError(409, "Conflicto", "No se pudo usar ese correo."));
    renderAt("/settings/account");
    fireEvent.click(screen.getByRole("button", { name: "Guardar correo" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No se pudo usar ese correo.");
  });

  it("en dual sigue el formulario de contraseña de siempre", () => {
    auth.mode = "dual";
    renderAt("/settings/account");
    expect(screen.getByLabelText("Contraseña actual")).toBeTruthy();
    expect(screen.getByLabelText("Confirma con tu contraseña")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirmar identidad" })).toBeNull();
  });
});

describe("modo oidc: reautenticación fallida", () => {
  beforeEach(() => {
    auth.mode = "oidc";
  });

  it("?reauth=error se anuncia como alerta, deja al usuario en su sección y limpia la URL", async () => {
    renderAt("/settings/account?reauth=error&otro=1");
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se ha podido confirmar tu identidad/);
    expect(screen.getByRole("heading", { name: "Mi cuenta" })).toBeTruthy();
    await waitFor(() => expect(where()).toBe("/settings/account?otro=1"));
    expect(screen.getByRole("alert").textContent).toMatch(/No se ha podido confirmar tu identidad/);
  });

  it("un valor distinto de «error» no muestra nada", () => {
    renderAt("/settings/security?reauth=<b>hola</b>");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.body.innerHTML).not.toContain("<b>hola</b>");
  });

  it("sin el parámetro no hay alerta", () => {
    renderAt("/settings/account");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("modo oidc: zona de peligro", () => {
  beforeEach(() => {
    auth.mode = "oidc";
  });

  it("sin `rat` no hay botón de borrar ni campo de contraseña: «Confirmar identidad» vuelve a la zona de peligro", () => {
    renderAt("/settings/danger", [server("s2", "Ajeno", "Member")]);
    expect(screen.queryByLabelText("Contraseña")).toBeNull();
    expect(screen.queryByRole("button", { name: "Eliminar mi cuenta" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar identidad" }));
    expect(goTo).toHaveBeenCalledExactlyOnceWith("/api/auth/oidc/start?returnTo=%2Fsettings%2Fdanger&purpose=reauth");
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it("con `rat` vigente basta ELIMINAR exacto y se borra sin contraseña", async () => {
    reauthenticatedToken(20);
    renderAt("/settings/danger", [server("s2", "Ajeno", "Member")]);
    const button = screen.getByRole("button", { name: "Eliminar mi cuenta" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Escribe ELIMINAR para confirmar"), { target: { value: "eliminar" } });
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Escribe ELIMINAR para confirmar"), { target: { value: "ELIMINAR" } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(deleteAccount).toHaveBeenCalledExactlyOnceWith(undefined, "ELIMINAR"));
  });

  it("un 403 con `reauth` no cierra la sesión: vuelve a pedir la identidad", async () => {
    reauthenticatedToken(20);
    deleteAccount.mockRejectedValueOnce(new ApiError(403, "Prohibido", "Confirma tu identidad.", {}, { reauth: true }));
    renderAt("/settings/danger", [server("s2", "Ajeno", "Member")]);
    fireEvent.change(screen.getByLabelText("Escribe ELIMINAR para confirmar"), { target: { value: "ELIMINAR" } });
    fireEvent.click(screen.getByRole("button", { name: "Eliminar mi cuenta" }));
    expect(await screen.findByRole("button", { name: "Confirmar identidad" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(logoutAll).not.toHaveBeenCalled();
  });

  it("siendo propietario sigue bloqueado y con enlaces, sin pedir identidad", () => {
    renderAt("/settings/danger", [server("s1", "Servidor ficticio", "Owner")]);
    expect((screen.getByRole("button", { name: "Eliminar mi cuenta" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Servidor ficticio" }).getAttribute("href")).toBe("/servers/s1/settings");
    expect(screen.queryByRole("button", { name: "Confirmar identidad" })).toBeNull();
  });
});
