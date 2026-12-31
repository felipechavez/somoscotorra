import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { soundsApi } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { Role } from "../../api/types";
import { ServersContext } from "../../pages/ServersContext";
import type { VoiceSession } from "../controller";
import { PlaybackStore, type Playback } from "./playback";
import { DEAFENED_TEXT, DISABLED_TEXT, E2EE_SOUNDS_TEXT, MUTED_BY_MOD_TEXT, NOT_CONNECTED_TEXT, ROLE_LOST_TEXT, Soundboard, UPLOAD_PENDING_TEXT } from "./Soundboard";
import { soundboardSettings } from "./settings";
import { useUploads } from "./useUploads";

vi.mock("./prepareSound", async (original) => ({
  ...(await original<typeof import("./prepareSound")>()),
  openSound: async () => ({ samples: new Float32Array(48_000), length: 48_000 }),
}));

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
const onPreview = vi.fn(async () => true);
const onStopPreview = vi.fn();
let playing = new PlaybackStore();

let list: ReturnType<typeof vi.fn<typeof soundsApi.list>>;
let play: ReturnType<typeof vi.fn<typeof soundsApi.play>>;
let remove: ReturnType<typeof vi.fn<typeof soundsApi.remove>>;

beforeEach(() => {
  // jsdom no dibuja: sin contexto 2D la forma de onda se queda en blanco.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  list = vi.spyOn(soundsApi, "list").mockResolvedValue({ sounds: SOUNDS, max: 24 });
  play = vi.spyOn(soundsApi, "play").mockResolvedValue(undefined);
  remove = vi.spyOn(soundsApi, "remove").mockResolvedValue(undefined);
  onPress.mockClear();
  playing = new PlaybackStore();
});

afterEach(() => {
  cleanup();
  handlers.clear();
  soundboardSettings.setEnabled(true);
  soundboardSettings.setVolume(50);
  localStorage.clear();
});

/** Lo que hace `VoicePanel`: la subida por encima del botón, que solo está con la llamada viva y es otro en cada canal. */
function Call({ session, serverMuted }: { session: VoiceSession; serverMuted: boolean }) {
  const uploads = useUploads(session);
  if (session.status === "disconnected") return null;
  return <Soundboard key={session.channelId} session={session} serverMuted={serverMuted} onPress={onPress} onPreview={onPreview} onStopPreview={onStopPreview} playing={playing} uploads={uploads} />;
}

function view(changes: Partial<VoiceSession> = {}, { serverMuted = false, role = "Member" as Role } = {}) {
  return (
    <ServersContext value={{ servers: [{ id: "s0", name: "Otro", role: "Owner" }, { id: "s1", name: "Servidor ficticio", role }] as never, refresh: vi.fn(), upsert: vi.fn(), remove: vi.fn() }}>
      <Call session={{ ...session, ...changes }} serverMuted={serverMuted} />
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

const addButton = () => screen.queryByRole("button", { name: "Añadir" });
const removeToggle = () => screen.queryByRole("button", { name: "Quitar" });
const confirm = () => screen.getByRole("dialog", { name: "Quitar sonido" });
const click = (element: Element) => act(async () => void fireEvent.click(element));

describe("Panel de sonidos: gestión", () => {
  it("un miembro no ve «Añadir» ni «Quitar»", async () => {
    await open();
    expect(addButton()).toBeNull();
    expect(removeToggle()).toBeNull();
  });

  it.each(["Admin", "Owner"] as Role[])("%s los ve, y aparecen y desaparecen al cambiar el rol", async (role) => {
    const rendered = await open({}, { role: "Member" });
    rendered.rerender(view({}, { role }));
    expect(addButton()).toBeTruthy();
    expect(removeToggle()!.getAttribute("aria-pressed")).toBe("false");
    rendered.rerender(view({}, { role: "Member" }));
    expect(addButton()).toBeNull();
    expect(removeToggle()).toBeNull();
  });

  it("sin sonidos solo hay «Añadir»", async () => {
    list.mockResolvedValue({ sounds: [], max: 24 });
    await open({}, { role: "Admin" });
    expect(addButton()).toBeTruthy();
    expect(removeToggle()).toBeNull();
  });

  it("«Añadir» sustituye el panel por el diálogo; al cancelar o con Escape vuelve, con el foco en «Añadir»", async () => {
    await open({}, { role: "Admin" });
    for (const close of [
      () => click(screen.getByRole("button", { name: "Cancelar" })),
      () => act(async () => void fireEvent.keyDown(document.activeElement!, { key: "Escape" })),
    ]) {
      await click(addButton()!);
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(screen.getByRole("dialog", { name: "Añadir sonido" })).toBeTruthy();
      // Un clic dentro del diálogo no cierra nada.
      fireEvent.pointerDown(screen.getByLabelText("Nombre"));
      await close();
      expect(screen.getAllByRole("dialog")).toEqual([dialog()]);
      expect(document.activeElement).toBe(addButton());
    }
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("con la cuota llena «Añadir» no abre nada y explica el máximo", async () => {
    list.mockResolvedValue({ sounds: SOUNDS, max: 2 });
    await open({}, { role: "Admin" });
    const button = addButton()!;
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent)
      .toBe("El servidor ya tiene el máximo de 2 sonidos. Quita uno para añadir otro.");
    await click(button);
    expect(screen.getAllByRole("dialog")).toEqual([dialog()]);
  });

  it("«Quitar» convierte cada sonido en una papelera con su nombre, también ensordecido", async () => {
    await open({ deafened: true }, { role: "Admin" });
    fireEvent.click(removeToggle()!);
    expect(removeToggle()!.getAttribute("aria-pressed")).toBe("true");
    const trash = screen.getByRole("button", { name: "Quitar «Bocina»" }) as HTMLButtonElement;
    expect(trash.disabled).toBe(false);
    expect(trash.querySelector(".soundboard-trash")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Quitar «<img src=x>»" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Reproducir/ })).toBeNull();
    fireEvent.click(removeToggle()!);
    expect(soundButton("Bocina").disabled).toBe(true);
    expect(play).not.toHaveBeenCalled();
  });

  async function askToRemove() {
    const rendered = await open({}, { role: "Admin" });
    fireEvent.click(removeToggle()!);
    await click(screen.getByRole("button", { name: "Quitar «Bocina»" }));
    expect(screen.getAllByRole("dialog")).toEqual([confirm()]);
    expect(confirm().textContent).toContain("¿Quitar «Bocina»?");
    expect(remove).not.toHaveBeenCalled();
    return rendered;
  }

  it("confirmar borra, vuelve al panel en modo quitar y enfoca «Quitar»", async () => {
    await askToRemove();
    await click(within(confirm()).getByRole("button", { name: "Quitar" }));
    expect(remove).toHaveBeenCalledExactlyOnceWith("s1", "a");
    expect(screen.queryByRole("button", { name: "Quitar «Bocina»" })).toBeNull();
    expect(screen.getByRole("button", { name: "Quitar «<img src=x>»" })).toBeTruthy();
    expect(document.activeElement).toBe(removeToggle());
  });

  it("cancelar no borra y devuelve el foco a la papelera", async () => {
    await askToRemove();
    await click(within(confirm()).getByRole("button", { name: "Cancelar" }));
    expect(remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Quitar «Bocina»" }));
  });

  it("un 403 al borrar se muestra en la confirmación", async () => {
    remove.mockRejectedValueOnce(new ApiError(403, "Prohibido", "No tienes permiso para realizar esta acción."));
    await askToRemove();
    await click(within(confirm()).getByRole("button", { name: "Quitar" }));
    expect(within(confirm()).getByRole("alert").textContent).toBe("No tienes permiso para realizar esta acción.");
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("dos clics en la confirmación borran una sola vez", async () => {
    remove.mockReturnValue(new Promise(() => undefined));
    await askToRemove();
    const button = within(confirm()).getByRole("button", { name: "Quitar" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it.each(["Añadir sonido", "Quitar sonido"])("al perder el rol con «%s» abierto, se cierra, lo dice y no hay gestión", async (name) => {
    const rendered = await open({}, { role: "Admin" });
    if (name === "Añadir sonido") await click(addButton()!);
    else {
      fireEvent.click(removeToggle()!);
      await click(screen.getByRole("button", { name: "Quitar «Bocina»" }));
    }
    expect(screen.getByRole("dialog", { name })).toBeTruthy();
    await act(async () => rendered.rerender(view({}, { role: "Member" })));
    expect(screen.getAllByRole("dialog")).toEqual([dialog()]);
    expect(screen.getByRole("alert").textContent).toBe(ROLE_LOST_TEXT);
    expect(soundButton("Bocina")).toBeTruthy();
    expect(addButton()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("switch"));
    expect(remove).not.toHaveBeenCalled();
  });

  it("al terminar la llamada con el diálogo abierto, desaparece y suelta sus suscripciones", async () => {
    const rendered = await open({}, { role: "Admin" });
    await click(addButton()!);
    rendered.unmount();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect([...handlers.values()].every((set) => set.size === 0)).toBe(true);
  });
});

describe("Panel de sonidos: cerrar mientras sube", () => {
  let resolve: () => void;
  let reject: (error: unknown) => void;
  let create: ReturnType<typeof vi.fn<typeof soundsApi.create>>;

  beforeEach(() => {
    create = vi.spyOn(soundsApi, "create").mockImplementation(
      () =>
        new Promise((ok, fail) => {
          resolve = () => ok({ id: "n", name: "Nuevo", emoji: null, durationMs: 1000 });
          reject = fail;
        }),
    );
  });

  async function uploadAndClose(how: "button" | "escape" = "button") {
    const rendered = await open({}, { role: "Admin" });
    await click(addButton()!);
    await act(async () => void fireEvent.change(screen.getByLabelText("Archivo de audio"), { target: { files: [new File(["x"], "Nuevo.wav")] } }));
    const form = screen.getByRole("button", { name: "Añadir" }).closest("form")!;
    await act(async () => void fireEvent.submit(form));
    if (how === "button") await click(screen.getByRole("button", { name: "Cerrar" }));
    else await act(async () => void fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    expect(screen.getAllByRole("dialog")).toEqual([dialog()]);
    return rendered;
  }
  const newSound = { id: "n", name: "Nuevo", emoji: null, durationMs: 1000 };

  it.each(["button", "escape"] as const)("vuelve al panel (%s), que no deja lanzar otra y dice por qué", async (how) => {
    await uploadAndClose(how);
    const button = addButton()!;
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBe(UPLOAD_PENDING_TEXT);
    await click(button);
    expect(screen.getAllByRole("dialog")).toEqual([dialog()]);
    // Tampoco al cerrar el panel y volver a abrirlo.
    await click(trigger());
    await click(trigger());
    await screen.findByRole("list");
    expect(addButton()!.getAttribute("aria-disabled")).toBe("true");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("si sale bien, el sonido aparece una sola vez y se puede añadir otro", async () => {
    await uploadAndClose();
    list.mockResolvedValue({ sounds: [...SOUNDS, newSound], max: 24 });
    await act(async () => resolve());
    expect(screen.getAllByRole("button", { name: "Reproducir «Nuevo»" })).toHaveLength(1);
    expect(addButton()!.getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    [409, "El servidor ya tiene el máximo de 24 sonidos.", "No se ha añadido «Nuevo»: El servidor ya tiene el máximo de 24 sonidos."],
    [0, "x", "«Nuevo»: No se pudo confirmar si el sonido se ha guardado. Antes de repetirlo, comprueba en el panel que no esté ya."],
  ])("si falla (%i) con el panel abierto, lo dice y vuelve a pedir la lista", async (status, detail, text) => {
    await uploadAndClose();
    await act(async () => reject(new ApiError(status, "Error", detail)));
    expect(screen.getByRole("alert").textContent).toBe(text);
    expect(list).toHaveBeenCalledTimes(2);
    // Con el panel cerrado y vuelto a abrir ya no está.
    await click(trigger());
    await click(trigger());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("si falla con el panel cerrado, al abrirlo no arrastra el error", async () => {
    await uploadAndClose();
    await click(trigger());
    await act(async () => reject(new ApiError(500, "Error", "Error del servidor.")));
    expect(screen.queryByRole("dialog")).toBeNull();
    await click(trigger());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("un fallo que ya se ve en el diálogo no se repite en el panel", async () => {
    await open({}, { role: "Admin" });
    await click(addButton()!);
    await act(async () => void fireEvent.change(screen.getByLabelText("Archivo de audio"), { target: { files: [new File(["x"], "Nuevo.wav")] } }));
    await act(async () => void fireEvent.submit(screen.getByRole("button", { name: "Añadir" }).closest("form")!));
    await act(async () => reject(new ApiError(409, "Error", "El servidor ya tiene el máximo de 24 sonidos.")));
    expect(screen.getByRole("alert").textContent).toBe("El servidor ya tiene el máximo de 24 sonidos.");
    await click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getAllByRole("dialog")).toEqual([dialog()]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  const elsewhere = { "otro canal": { channelId: "c2" }, "otro servidor": { serverId: "s0", channelId: "c9" }, "fin de la llamada": { status: "disconnected" as const } };

  it.each(["otro canal", "otro servidor", "fin de la llamada"] as const)("la respuesta que llega tras %s no hace nada", async (change) => {
    const rendered = await uploadAndClose();
    rendered.rerender(view(elsewhere[change], { role: "Admin" }));
    if (change !== "fin de la llamada") await click(trigger());
    const calls = list.mock.calls.length;
    await act(async () => reject(new ApiError(500, "Error", "Error del servidor.")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(list).toHaveBeenCalledTimes(calls);
    if (change !== "fin de la llamada") expect(addButton()!.getAttribute("aria-disabled")).toBeNull();
  });

  it.each(["otro canal", "fin de la llamada"] as const)("volver al mismo canal tras %s no recupera la subida pendiente", async (change) => {
    const rendered = await uploadAndClose();
    rendered.rerender(view(elsewhere[change], { role: "Admin" }));
    rendered.rerender(view({}, { role: "Admin" }));
    await click(trigger());
    expect(addButton()!.getAttribute("aria-disabled")).toBeNull();
    await act(async () => reject(new ApiError(500, "Error", "Error del servidor.")));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Panel de sonidos: foco y modo quitar", () => {
  async function cancelWithDeleteSent() {
    let done!: () => void;
    remove.mockReturnValueOnce(new Promise<void>((ok) => (done = () => ok())));
    await open({}, { role: "Admin" });
    fireEvent.click(removeToggle()!);
    await click(screen.getByRole("button", { name: "Quitar «Bocina»" }));
    await click(within(confirm()).getByRole("button", { name: "Quitar" }));
    await click(within(confirm()).getByRole("button", { name: "Cancelar" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Quitar «Bocina»" }));
    return () => act(async () => done());
  }

  it("si el borrado enviado hace desaparecer el botón con el foco, este pasa a «Quitar»", async () => {
    const done = await cancelWithDeleteSent();
    await done();
    expect(screen.queryByRole("button", { name: "Quitar «Bocina»" })).toBeNull();
    expect(document.activeElement).toBe(removeToggle());
  });

  it("si el foco estaba en otro sitio, no se mueve", async () => {
    const done = await cancelWithDeleteSent();
    // Fuera del panel: lo último enfocado dentro sigue siendo el botón que va a desaparecer.
    screen.getByRole("button", { name: "Fuera" }).focus();
    await done();
    expect(screen.queryByRole("button", { name: "Quitar «Bocina»" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Fuera" }));
  });

  it("si era el último sonido, pasa al interruptor", async () => {
    list.mockResolvedValue({ sounds: [SOUNDS[0]!], max: 24 });
    const done = await cancelWithDeleteSent();
    await done();
    expect(document.activeElement).toBe(screen.getByRole("switch"));
  });

  it("si al perder el rol desaparece «Añadir» con el foco, este pasa al interruptor", async () => {
    const rendered = await open({}, { role: "Admin" });
    act(() => addButton()!.focus());
    await act(async () => rendered.rerender(view({}, { role: "Member" })));
    expect(document.activeElement).toBe(screen.getByRole("switch"));
  });

  it("el cierre que llega tarde de un borrado cancelado no cierra la confirmación siguiente", async () => {
    const done = await cancelWithDeleteSent();
    await click(screen.getByRole("button", { name: "Quitar «<img src=x>»" }));
    await done();
    expect(screen.getByRole("dialog", { name: "Quitar sonido" }).textContent).toContain("<img src=x>");
  });

  it("al vaciarse la lista se sale del modo quitar: lo que llegue después se puede reproducir", async () => {
    await open({}, { role: "Admin" });
    fireEvent.click(removeToggle()!);
    list.mockResolvedValue({ sounds: [], max: 24 });
    await emit("SoundsChanged", { serverId: "s1" });
    list.mockResolvedValue({ sounds: SOUNDS, max: 24 });
    await emit("SoundsChanged", { serverId: "s1" });
    expect(soundButton("Bocina")).toBeTruthy();
    expect(removeToggle()!.getAttribute("aria-pressed")).toBe("false");
  });

  it("al perder el rol se sale del modo quitar, también al recuperarlo", async () => {
    const rendered = await open({}, { role: "Admin" });
    fireEvent.click(removeToggle()!);
    await act(async () => rendered.rerender(view({}, { role: "Member" })));
    expect(soundButton("Bocina")).toBeTruthy();
    await act(async () => rendered.rerender(view({}, { role: "Admin" })));
    expect(soundButton("Bocina")).toBeTruthy();
    expect(removeToggle()!.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("Panel de sonidos: borde mientras suena", () => {
  const playback = (soundId: string, changes: Partial<Playback> = {}): Playback => ({ id: 1, soundId, startedAt: performance.now(), durationMs: 4000, ...changes });
  const sound = (name: string) => act(async () => void playing.set([playback(name)]));
  const set = (...list: Playback[]) => act(async () => void playing.set(list));
  const borders = () => [...document.querySelectorAll<HTMLElement>(".soundboard-progress")];
  const borderOf = (name: string) => soundButton(name).querySelector<HTMLElement>(".soundboard-progress");

  it("aparece solo en el botón que suena y desaparece al terminar, sin cambiar su nombre", async () => {
    await open();
    expect(borders()).toHaveLength(0);
    await sound("a");
    expect(borders()).toEqual([borderOf("Bocina")]);
    expect(borderOf("Bocina")!.getAttribute("aria-hidden")).toBe("true");
    expect(borderOf("Bocina")!.style.animationDuration).toBe("4000ms");
    expect(soundButton("Bocina").textContent).toBe("📣Bocina");
    await set();
    expect(borders()).toHaveLength(0);
  });

  it("dos sonidos a la vez, dos bordes; repetir reinicia solo el suyo", async () => {
    await open();
    const bocina = playback("a");
    await set(bocina, playback("b", { id: 2 }));
    expect(borders()).toHaveLength(2);
    const before = borderOf("Bocina");
    const other = borderOf("<img src=x>");
    await set(playback("a", { id: 3 }), playback("b", { id: 2 }));
    expect(borderOf("Bocina")).not.toBe(before);
    expect(borderOf("<img src=x>")).toBe(other);
  });

  it("si el mismo sonido suena dos veces, un solo borde que sigue a la última", async () => {
    await open();
    await set(playback("a", { userId: "u1", durationMs: 4000 }), playback("a", { id: 2, userId: "u2", durationMs: 6000 }));
    expect(borders()).toHaveLength(1);
    expect(borders()[0]!.style.animationDuration).toBe("6000ms");
  });

  it("al abrir a mitad parte de lo transcurrido", async () => {
    playing.set([playback("a", { startedAt: performance.now() - 1500 })]);
    await open();
    const delay = parseFloat(borderOf("Bocina")!.style.animationDelay);
    expect(delay).toBeLessThanOrEqual(-1500);
    expect(delay).toBeGreaterThan(-3500);
  });

  it("mover el volumen, pasar a «Quitar» o recargar la lista no lo reinicia ni lo desplaza", async () => {
    await open({}, { role: "Admin" });
    await set(playback("a", { startedAt: performance.now() - 1000 }));
    const border = borderOf("Bocina")!;
    const delay = border.style.animationDelay;
    const untouched = () => {
      expect(borders()).toEqual([border]);
      expect(border.style.animationDelay).toBe(delay);
    };
    await new Promise((resolve) => setTimeout(resolve, 20));
    fireEvent.change(screen.getByRole("slider", { name: "Volumen de los sonidos" }), { target: { value: "20" } });
    untouched();
    await click(removeToggle()!);
    untouched();
    await emit("SoundsChanged", { serverId: "s1" });
    untouched();
  });
});
