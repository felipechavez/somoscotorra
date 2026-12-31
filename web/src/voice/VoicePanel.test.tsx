import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { soundsApi } from "../api/client";
import { ApiError } from "../api/errors";
import { ServersContext } from "../pages/ServersContext";
import { noiseSettings } from "./noise/settings";
import { PlaybackStore } from "./soundboard/playback";
import { UPLOAD_PENDING_TEXT } from "./soundboard/Soundboard";
import { VoicePanel } from "./VoicePanel";
import { VoiceDockProvider, useVoiceDockSlot } from "./VoiceDock";

const session = {
  serverId: "s1", serverName: "Servidor ficticio", channelId: "c1", channelName: "Sala ficticia", e2ee: false,
  status: "connected", muted: false, deafened: false, listenOnly: false, audioBlocked: false, notice: null, error: null,
  canRetry: true, speaking: [], inputs: [], outputs: [], inputId: "", outputId: "", streams: [], watching: [], listening: null, stageOpen: false,
  screenSharing: false, screenPending: false, screenNotice: null, micBlocked: false, screenAllowed: true,
  encryption: {}, pushToTalk: false, transmitting: false, noiseFilter: "active",
};
const defaults = { ...session };
const noop = vi.fn();
const resumeSounds = vi.hoisted(() => vi.fn());
const silent = new PlaybackStore();
vi.mock("./soundboard/useSoundPlayback", () => ({
  useSoundPlayback: () => ({ resume: resumeSounds, preview: async () => true, stopPreview: () => undefined, playing: silent }),
}));

vi.mock("./VoiceContext", () => ({
  useVoice: () => ({
    session, states: {}, leave: noop, retry: noop, changePassword: noop, toggleMute: noop, toggleDeafen: noop,
    toggleScreenShare: noop, openStage: noop, startAudio: noop, setDevice: noop,
  }),
}));
vi.mock("./soundboard/prepareSound", async (original) => ({
  ...(await original<typeof import("./soundboard/prepareSound")>()),
  openSound: async () => ({ samples: new Float32Array(48_000), length: 48_000 }),
}));
// Los sonidos del panel (botón y reproducción) tienen sus propias pruebas; aquí no hay conexión de tiempo real.
vi.mock("../realtime/RealtimeContext", () => ({ useRealtimeEvent: () => undefined }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", displayName: "Usuario Ficticio" } }) }));

beforeEach(() => {
  // jsdom no dibuja: sin contexto 2D la forma de onda se queda en blanco.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  Object.assign(session, defaults);
  noiseSettings.setEnabled(true);
  localStorage.clear();
});

function Slot() {
  return <div data-testid="slot" ref={useVoiceDockSlot()} />;
}

function renderApp(withSlot: boolean) {
  return render(
    <MemoryRouter>
      <VoiceDockProvider>
        {withSlot && <Slot />}
        <div className="app-main" data-testid="main"><VoicePanel /></div>
      </VoiceDockProvider>
    </MemoryRouter>,
  );
}

const expandButton = () => screen.getByRole("button", { name: "Detalles y ajustes de voz" });

/** Expande el panel y devuelve la zona que controla el botón. */
function expand(): HTMLElement {
  fireEvent.click(expandButton());
  return document.getElementById(expandButton().getAttribute("aria-controls")!)!;
}

describe("VoicePanel y su ranura en la barra lateral", () => {
  it("con ranura registrada se pinta en ella y solo una vez", () => {
    renderApp(true);
    const slot = screen.getByTestId("slot");
    expect(screen.getAllByRole("region", { name: "Conexión de voz" })).toHaveLength(1);
    expect(within(slot).getByRole("region", { name: "Conexión de voz" })).toBeTruthy();
    expect(within(screen.getByTestId("main")).queryByRole("region", { name: "Conexión de voz" })).toBeNull();
  });

  it("sin ranura se pinta en .app-main y solo una vez", () => {
    renderApp(false);
    expect(screen.getAllByRole("region", { name: "Conexión de voz" })).toHaveLength(1);
    expect(within(screen.getByTestId("main")).getByRole("region", { name: "Conexión de voz" })).toBeTruthy();
  });

  it("los botones de icono conservan su nombre accesible y su title", () => {
    renderApp(false);
    for (const name of ["Silenciar", "Ensordecer", "Desconectar"]) {
      const button = screen.getByRole("button", { name });
      expect(button.getAttribute("title")).toBe(name);
      expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("el botón «Sonidos» está en la barra solo con la llamada activa, y deshabilitado mientras no esté conectada", () => {
    renderApp(false);
    expect((screen.getByRole("button", { name: "Sonidos" }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    session.status = "connecting";
    renderApp(false);
    expect((screen.getByRole("button", { name: "Sonidos" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    session.status = "disconnected";
    renderApp(false);
    expect(screen.queryByRole("button", { name: "Sonidos" })).toBeNull();
  });

  it("«Activar audio» reanuda también los sonidos del panel", () => {
    session.audioBlocked = true;
    renderApp(false);
    fireEvent.click(screen.getByRole("button", { name: "Activar audio" }));
    expect(resumeSounds).toHaveBeenCalledTimes(1);
    expect(noop).toHaveBeenCalled();
  });

  it("el interruptor de supresión de ruido está en el panel expandido y cambia la preferencia", () => {
    renderApp(false);
    const toggle = within(expand()).getByLabelText("Supresión de ruido") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(noiseSettings.getSnapshot().enabled).toBe(false);
    expect(toggle.checked).toBe(false);
  });

  it("el aviso de fallo se ve con el panel contraído y solo con la supresión fallida en una llamada viva", () => {
    session.noiseFilter = "fallback";
    renderApp(false);
    const notice = screen.getByTestId("noise-fallback");
    expect(notice.textContent).toBe("No se pudo activar la supresión de ruido: se usa la del navegador.");
    expect(screen.queryByLabelText("Supresión de ruido")).toBeNull();
  });

  it.each(["pending", "off", "active"])("con noiseFilter %s no hay aviso de fallo", (state) => {
    session.noiseFilter = state;
    renderApp(false);
    expect(screen.queryByTestId("noise-fallback")).toBeNull();
  });

  it("con la sesión desconectada no hay aviso de fallo", () => {
    session.noiseFilter = "fallback";
    session.status = "disconnected";
    renderApp(false);
    expect(screen.queryByTestId("noise-fallback")).toBeNull();
  });

  it("ningún control nuevo del panel lleva «Micrófono» en su nombre: el selector sigue siendo único", () => {
    renderApp(false);
    expand();
    const panel = screen.getByRole("region", { name: "Conexión de voz" });
    expect(within(panel).getAllByLabelText(/Micrófono/)).toHaveLength(1);
    expect(within(panel).getByRole("combobox", { name: "Micrófono" })).toBeTruthy();
  });
});

describe("Estado compacto y panel expandido", () => {
  it.each([
    ["connected", "Conectado"],
    ["connecting", "Conectando…"],
    ["reconnecting", "Reconectando…"],
    ["disconnected", "Desconectado"],
  ])("el pulso con estado %s lleva el texto «%s», y canal y servidor en el tooltip", (status, text) => {
    session.status = status;
    renderApp(false);
    const announced = screen.getByRole("status");
    expect(announced.textContent).toBe(text);
    const icon = announced.parentElement!;
    expect(icon.getAttribute("data-status")).toBe(status);
    expect(icon.querySelector(".voice-pulse")?.getAttribute("aria-hidden")).toBe("true");
    expect(icon.getAttribute("title")).toBe(`${text} · Sala ficticia · Servidor ficticio`);
  });

  it("sin conexión, el chevron va antes de la fila de «Volver a entrar» y «Cerrar» (orden visual y de tabulación)", () => {
    session.status = "disconnected";
    renderApp(false);
    const retry = screen.getByRole("button", { name: "Volver a entrar" });
    expect(expandButton().nextElementSibling).toBe(retry.parentElement);
    expect(retry.nextElementSibling).toBe(screen.getByRole("button", { name: "Cerrar" }));
  });

  it("con cifrado muestra el candado con su explicación", () => {
    session.e2ee = true;
    renderApp(false);
    expect(screen.getByTestId("e2ee-status").getAttribute("title")).toBe("Cifrado de extremo a extremo con la contraseña del canal.");
    expect(screen.getByRole("img", { name: "Cifrado de extremo a extremo con la contraseña del canal." })).toBeTruthy();
  });

  it("contraído no muestra título ni ajustes; expandir los muestra sobre la fila y contraer los quita", () => {
    renderApp(false);
    expect(expandButton().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getAllByText("Conectado")).toHaveLength(1);

    const details = expand();
    expect(expandButton().getAttribute("aria-expanded")).toBe("true");
    expect(details.className).toBe("voice-details");
    expect(within(details).getByText("Conectado").getAttribute("aria-hidden")).toBe("true");
    expect(details.textContent).toContain("Sala ficticia · Servidor ficticio");
    expect(within(details).getByRole("combobox", { name: "Micrófono" })).toBeTruthy();
    // jsdom no tiene `setSinkId`: en lugar del selector de altavoz sale la explicación.
    expect(details.textContent).toContain("no permite elegir el altavoz");
    expect(details.compareDocumentPosition(screen.getByRole("button", { name: "Silenciar" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(expandButton());
    expect(expandButton().getAttribute("aria-expanded")).toBe("false");
    expect(details.className).toBe("visually-hidden");
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("elegir un dispositivo llama a setDevice", () => {
    session.inputs = [{ deviceId: "a", label: "Uno" }, { deviceId: "b", label: "Dos" }] as never;
    session.inputId = "a";
    renderApp(false);
    expand();
    fireEvent.click(screen.getByRole("combobox", { name: "Micrófono" }));
    fireEvent.click(screen.getByRole("option", { name: "Dos" }));
    expect(noop).toHaveBeenCalledWith("audioinput", "b");
  });

  it.each([
    ["connecting", "Conectando…"],
    ["disconnected", "Desconectado"],
  ])("expandido y con estado %s muestra el título pero no los ajustes", (status, text) => {
    session.status = status;
    renderApp(false);
    const details = expand();
    expect(within(details).getByText(text)).toBeTruthy();
    expect(within(details).queryByRole("combobox")).toBeNull();
  });
});

describe("Subida de un sonido al entrar o salir de la barra lateral", () => {
  const app = (withSlot: boolean) => (
    <ServersContext value={{ servers: [{ id: "s1", name: "Servidor ficticio", role: "Admin" }] as never, refresh: noop, upsert: noop, remove: noop }}>
      <MemoryRouter>
        <VoiceDockProvider>
          {withSlot && <Slot />}
          <div className="app-main" data-testid="main"><VoicePanel /></div>
        </VoiceDockProvider>
      </MemoryRouter>
    </ServersContext>
  );
  const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

  it("«Añadir» sigue bloqueado y lo explica, y si la subida falla el panel avisa", async () => {
    vi.spyOn(soundsApi, "list").mockResolvedValue({ sounds: [], max: 24 });
    let reject!: (error: unknown) => void;
    const create = vi.spyOn(soundsApi, "create").mockReturnValue(new Promise((_, fail) => (reject = fail)));
    const rendered = render(app(true));
    await click("Sonidos");
    await click("Añadir");
    await act(async () => void fireEvent.change(screen.getByLabelText("Archivo de audio"), { target: { files: [new File(["x"], "Nuevo.wav")] } }));
    await act(async () => void fireEvent.submit(screen.getByRole("button", { name: "Añadir" }).closest("form")!));
    await click("Cerrar");

    // A Inicio o Ajustes y de vuelta: el panel pasa del portal a `.app-main` y otra vez a la ranura.
    for (const withSlot of [false, true]) {
      rendered.rerender(app(withSlot));
      expect(within(screen.getByTestId(withSlot ? "slot" : "main")).getByRole("button", { name: "Sonidos" })).toBeTruthy();
      await click("Sonidos");
      const add = screen.getByRole("button", { name: "Añadir" });
      expect(add.getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByText(UPLOAD_PENDING_TEXT)).toBeTruthy();
    }

    await act(async () => reject(new ApiError(0, "Sin conexión", "Sin respuesta.")));
    expect(screen.getByRole("alert").textContent).toContain("«Nuevo»: No se pudo confirmar");
    expect(screen.getByRole("button", { name: "Añadir" }).getAttribute("aria-disabled")).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });
});
