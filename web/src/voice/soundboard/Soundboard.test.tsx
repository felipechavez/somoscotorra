import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { soundsApi } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { Role } from "../../api/types";
import { ServersContext } from "../../pages/ServersContext";
import type { VoiceSession } from "../controller";
import { DEAFENED_TEXT, DISABLED_TEXT, E2EE_SOUNDS_TEXT, MUTED_BY_MOD_TEXT, NOT_CONNECTED_TEXT, Soundboard } from "./Soundboard";
import { soundboardSettings } from "./settings";

const handlers = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock("../../realtime/RealtimeContext", async () => {
  const { useEffect } = await import("react");
  return {
    useRealtimeEvent: (name: string, handler: (payload: unknown) => void) => {
      useEffect(() => {
        const set = handlers.get(name) ?? new Set();
        handlers.set(name, set.add(handler));
        return () => void set.delete(handler);
      }, [name, handler]);
    },
  };
});

const SOUNDS = [
  { id: "a", name: "Bocina", emoji: "📣", durationMs: 1000 },
  { id: "b", name: "<img src=x>", emoji: null, durationMs: 500 },
];
const session = { serverId: "s1", channelId: "c1", status: "connected", deafened: false, e2ee: false } as VoiceSession;
const onPress = vi.fn();

let list: ReturnType<typeof vi.fn<typeof soundsApi.list>>;
let play: ReturnType<typeof vi.fn<typeof soundsApi.play>>;

beforeEach(() => {
  list = vi.spyOn(soundsApi, "list").mockResolvedValue({ sounds: SOUNDS, max: 24 });
  play = vi.spyOn(soundsApi, "play").mockResolvedValue(undefined);
  onPress.mockClear();
});

afterEach(() => {
  cleanup();
  handlers.clear();
  soundboardSettings.setEnabled(true);
  soundboardSettings.setVolume(50);
  localStorage.clear();
});

function view(changes: Partial<VoiceSession> = {}, { serverMuted = false, role = "Member" as Role } = {}) {
  return (
    <ServersContext value={{ servers: [{ id: "s0", name: "Otro", role: "Owner" }, { id: "s1", name: "Servidor ficticio", role }] as never, refresh: vi.fn(), upsert: vi.fn(), remove: vi.fn() }}>
      <Soundboard session={{ ...session, ...changes }} serverMuted={serverMuted} onPress={onPress} />
      <button type="button">Fuera</button>
    </ServersContext>
  );
}

const trigger = () => screen.getByRole("button", { name: "Sonidos" }) as HTMLButtonElement;
const dialog = () => screen.getByRole("dialog", { name: "Sonidos" });
const soundButton = (name: string) => screen.getByRole("button", { name: `Reproducir «${name}»` }) as HTMLButtonElement;

async function open(changes: Partial<VoiceSession> = {}, options?: { serverMuted?: boolean; role?: Role }) {
  const rendered = render(view(changes, options));
  fireEvent.click(trigger());
  await waitFor(() => expect(screen.queryByText("Cargando sonidos…")).toBeNull());
  return rendered;
}

const emit = (name: string, payload: unknown) => act(async () => handlers.get(name)?.forEach((h) => h(payload)));

describe("Panel de sonidos", () => {
  it("pide la lista del servidor de la llamada al abrir y pinta los nombres como texto", async () => {
    render(view());
    expect(list).not.toHaveBeenCalled();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger());
    expect(screen.getByText("Cargando sonidos…").getAttribute("role")).toBe("status");
    await screen.findByRole("list");
    expect(list).toHaveBeenCalledExactlyOnceWith("s1");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(soundButton("Bocina").textContent).toBe("📣Bocina");
    expect(soundButton("Bocina").querySelector(".soundboard-emoji")?.getAttribute("aria-hidden")).toBe("true");
    const sinEmoji = soundButton("<img src=x>");
    expect(sinEmoji.textContent).toBe("<img src=x>");
    expect(sinEmoji.querySelector("img")).toBeNull();
    expect(sinEmoji.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("pulsar reanuda el audio dentro del gesto y pide reproducir", async () => {
    await open();
    fireEvent.click(soundButton("Bocina"));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledExactlyOnceWith("s1", "a");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["Member" as Role, "Este servidor todavía no tiene sonidos. Los añaden sus administradores."],
    ["Admin" as Role, "Este servidor todavía no tiene sonidos. Como administrador, puedes añadir el primero."],
    ["Owner" as Role, "Este servidor todavía no tiene sonidos. Como administrador, puedes añadir el primero."],
  ])("vacío para %s", async (role, text) => {
    list.mockResolvedValue({ sounds: [], max: 24 });
    await open({}, { role });
    expect(within(dialog()).getByText(text)).toBeTruthy();
  });

  it("si la lista falla lo dice y deja reintentar", async () => {
    list.mockRejectedValueOnce(new ApiError(500, "Error", "Error del servidor. Inténtalo más tarde."));
    await open();
    expect(screen.getByRole("alert").textContent).toBe("Error del servidor. Inténtalo más tarde.");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await screen.findByRole("list");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["ensordecido", { deafened: true }, {}, DEAFENED_TEXT],
    ["silenciado por un moderador", {}, { serverMuted: true }, MUTED_BY_MOD_TEXT],
  ])("%s: botones deshabilitados y el motivo anunciado", async (_name, changes, options, text) => {
    await open(changes, options);
    expect(soundButton("Bocina").disabled).toBe(true);
    expect(within(dialog()).getByRole("status").textContent).toBe(text);
  });

  it("apagar los sonidos deshabilita la rejilla, lo explica y se guarda", async () => {
    await open();
    const toggle = screen.getByRole("switch", { name: "Oír los sonidos" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(soundboardSettings.getSnapshot().enabled).toBe(false);
    expect(soundButton("Bocina").disabled).toBe(true);
    expect(within(dialog()).getByRole("status").textContent).toBe(DISABLED_TEXT);
  });

  it("el volumen se cambia con su deslizador, con nombre y valor accesibles", async () => {
    await open();
    const slider = screen.getByRole("slider", { name: "Volumen de los sonidos" });
    expect(slider.getAttribute("aria-valuetext")).toBe("50 %");
    fireEvent.change(slider, { target: { value: "20" } });
    expect(soundboardSettings.getSnapshot().volume).toBe(20);
    expect(slider.getAttribute("aria-valuetext")).toBe("20 %");
  });

  it("al perder la conexión con el panel abierto, lo dice y deshabilita", async () => {
    const rendered = await open();
    rendered.rerender(view({ status: "reconnecting" }));
    expect(soundButton("Bocina").disabled).toBe(true);
    expect(within(dialog()).getByText(NOT_CONNECTED_TEXT)).toBeTruthy();
    expect(trigger().disabled).toBe(false);
  });

  it("sin conexión el botón no abre nada", () => {
    render(view({ status: "connecting" }));
    expect(trigger().disabled).toBe(true);
  });

  it.each([
    [403, "Un moderador te ha silenciado: no puedes reproducir sonidos."],
    [409, "No estás en un canal de voz de este servidor."],
    [409, "No puedes reproducir sonidos mientras estás ensordecido."],
    [429, "El canal ha alcanzado el límite de sonidos. Inténtalo en unos segundos."],
    [429, "Has superado el límite de intentos. Inténtalo más tarde."],
  ])("un %i muestra dentro del panel el motivo que da la API: %s", async (status, detail) => {
    play.mockRejectedValueOnce(new ApiError(status, "Error", detail));
    await open();
    fireEvent.click(soundButton("Bocina"));
    expect((await within(dialog()).findByRole("alert")).textContent).toBe(detail);
    // La siguiente pulsación lo quita.
    fireEvent.click(soundButton("Bocina"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("un 404 lo explica y vuelve a pedir la lista", async () => {
    play.mockRejectedValueOnce(new ApiError(404, "No encontrado", "El sonido no existe."));
    await open();
    fireEvent.click(soundButton("Bocina"));
    expect((await screen.findByRole("alert")).textContent).toBe("El sonido no existe.");
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it("en un canal cifrado avisa, y en uno normal no", async () => {
    const rendered = await open();
    expect(screen.queryByText(E2EE_SOUNDS_TEXT)).toBeNull();
    rendered.rerender(view({ e2ee: true }));
    expect(screen.getByText("Los sonidos no van cifrados: el servidor sabe cuál se pulsa y cuándo.")).toBeTruthy();
    expect(soundButton("Bocina").disabled).toBe(false);
  });

  it("se actualiza con SoundsChanged de su servidor y con Ready, no con el de otro", async () => {
    await open();
    await emit("SoundsChanged", { serverId: "s0" });
    expect(list).toHaveBeenCalledTimes(1);
    list.mockResolvedValue({ sounds: [{ id: "c", name: "Aplausos", emoji: "👏", durationMs: 100 }], max: 24 });
    await emit("SoundsChanged", { serverId: "s1" });
    expect(await screen.findByRole("button", { name: "Reproducir «Aplausos»" })).toBeTruthy();
    await emit("Ready", { serverIds: ["s1"], reconnected: true });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  });
});

describe("Panel de sonidos: foco y cierre", () => {
  it("al abrir, el foco entra en el panel", async () => {
    await open();
    expect(document.activeElement).toBe(screen.getByRole("switch"));
  });

  it("Escape cierra y devuelve el foco al botón, también si el foco ha caído en la página", async () => {
    await open();
    fireEvent.keyDown(soundButton("Bocina"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    fireEvent.click(trigger());
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("se cierra al pulsar fuera y no al pulsar dentro", async () => {
    await open();
    fireEvent.pointerDown(soundButton("Bocina"));
    expect(dialog()).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Fuera" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("se cierra con su propio botón", async () => {
    await open();
    fireEvent.pointerDown(trigger());
    fireEvent.click(trigger());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("al terminar la llamada (se desmonta) desaparece y suelta sus suscripciones", async () => {
    const rendered = await open();
    rendered.unmount();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect([...handlers.values()].every((set) => set.size === 0)).toBe(true);
    expect(() => fireEvent.keyDown(document.body, { key: "Escape" })).not.toThrow();
  });

  it("Tab desde el último control y Mayús+Tab desde el primero vuelven al botón", async () => {
    await open();
    fireEvent.keyDown(soundButton("<img src=x>"), { key: "Tab" });
    expect(document.activeElement).toBe(trigger());
    screen.getByRole("switch").focus();
    fireEvent.keyDown(screen.getByRole("switch"), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(trigger());
    screen.getByRole("switch").focus();
    fireEvent.keyDown(screen.getByRole("switch"), { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("switch"));
  });
});
