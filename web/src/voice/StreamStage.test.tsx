import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EyeIcon, EyeOffIcon, FullscreenExitIcon, FullscreenIcon, SpeakerIcon, SpeakerOffIcon } from "../components/icons";
import { iconButton } from "../testing/iconButton";
import type { ScreenStream } from "./screen";
import { StreamStage } from "./StreamStage";

const voice = vi.hoisted(() => ({
  session: null as { streams: unknown[]; watching: string[]; listening: string | null; deafened: boolean } | null,
  watch: vi.fn(), unwatch: vi.fn(), watchAll: vi.fn(), unwatchAll: vi.fn(), listen: vi.fn(),
  release: vi.fn(),
  attachStage: () => () => undefined,
  attachVideo: vi.fn(),
}));
vi.mock("./VoiceContext", () => ({ useVoice: () => voice }));

const stream = (userId: string, name: string, local = false): ScreenStream => ({ userId, name, local, audio: false, live: true });
const streams = [stream("u1", "Ana Ficticia"), stream("u2", "Beto Ficticio"), stream("u3", "Yo", true)];
const show = (watching: string[], list: ScreenStream[] = streams, listening: string | null = null, deafened = false) => {
  voice.session = { streams: list, watching, listening, deafened };
  voice.attachVideo.mockImplementation((userId: string) => () => voice.release(userId));
  return <StreamStage />;
};
const viewer = (name: string) => screen.getByRole("group", { name });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  Reflect.deleteProperty(document, "fullscreenElement");
  Reflect.deleteProperty(document, "exitFullscreen");
});

describe("StreamStage", () => {
  it("muestra un visor por transmisión mirada y deja de ver solo la elegida", () => {
    const { rerender } = render(show(["u1", "u2"]));
    expect(screen.getAllByTestId("stream-video")).toHaveLength(2);
    expect(voice.attachVideo.mock.calls.map((c) => c[0])).toEqual(["u1", "u2"]);

    fireEvent.click(within(viewer("Pantalla de Ana Ficticia")).getByRole("button", { name: "Dejar de ver la transmisión de Ana Ficticia" }));
    expect(voice.unwatch).toHaveBeenCalledExactlyOnceWith("u1");

    rerender(show(["u2"]));
    expect(screen.getAllByTestId("stream-video")).toHaveLength(1);
    expect(voice.release).toHaveBeenCalledExactlyOnceWith("u1");
    // El visor que queda no se vuelve a enganchar.
    expect(voice.attachVideo).toHaveBeenCalledTimes(2);
  });

  it("«Ver todas» aparece con dos o más y se deshabilita si ya se miran todas", () => {
    const { rerender } = render(show([]));
    expect(screen.getByRole("heading", { name: "Elige una transmisión para verla." })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ver todas" }));
    expect(voice.watchAll).toHaveBeenCalledOnce();

    rerender(show(["u1", "u2", "u3"]));
    expect(screen.getByRole("button", { name: "Ver todas" })).toHaveProperty("disabled", true);

    rerender(show([], [streams[0]!]));
    expect(screen.queryByRole("button", { name: "Ver todas" })).toBeNull();
  });

  it("«Escuchar» y «Silenciar» solo en transmisiones ajenas con audio, con marca escrita en la que suena", () => {
    const list = [{ ...streams[0]!, audio: true }, streams[1]!, { ...streams[2]!, audio: true }];
    const { rerender } = render(show(["u1", "u2", "u3"], list));
    for (const name of ["Pantalla de Beto Ficticio", "Vista previa de tu pantalla"]) {
      expect(within(viewer(name)).queryByRole("button", { name: /^(Escuchar|Silenciar)/ })).toBeNull();
    }
    expect(screen.queryByText("Con sonido")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Escuchar la transmisión de Ana Ficticia" }));
    expect(voice.listen).toHaveBeenLastCalledWith("u1");

    rerender(show(["u1", "u2", "u3"], list, "u1"));
    expect(within(viewer("Pantalla de Ana Ficticia")).getByText("Con sonido")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Silenciar la transmisión de Ana Ficticia" }));
    expect(voice.listen).toHaveBeenLastCalledWith(null);
  });

  it("ensordecido no hay marca ni borde de sonido, y vuelven al dejar de estarlo", () => {
    const list = [{ ...streams[0]!, audio: true }];
    const { rerender } = render(show(["u1"], list, "u1", true));
    expect(screen.queryByText("Con sonido")).toBeNull();
    expect(viewer("Pantalla de Ana Ficticia").classList.contains("sounding")).toBe(false);
    // La elección se conserva.
    expect(screen.getByRole("button", { name: "Silenciar la transmisión de Ana Ficticia" })).toBeTruthy();

    rerender(show(["u1"], list, "u1", false));
    expect(screen.getByText("Con sonido")).toBeTruthy();
    expect(viewer("Pantalla de Ana Ficticia").classList.contains("sounding")).toBe(true);
  });

  it("«Dejar de ver todas» solo aparece mirando dos o más", () => {
    const { rerender } = render(show(["u1"]));
    expect(screen.queryByRole("button", { name: "Dejar de ver todas" })).toBeNull();
    rerender(show(["u1", "u2"]));
    fireEvent.click(screen.getByRole("button", { name: "Dejar de ver todas" }));
    expect(voice.unwatchAll).toHaveBeenCalledOnce();
  });

  it("al quitar un visor solo se sale de pantalla completa si era el que la tenía", () => {
    const exit = vi.fn(async () => undefined);
    const { rerender } = render(show(["u1", "u2"]));
    const full = viewer("Pantalla de Beto Ficticio");
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => full });
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });

    rerender(show(["u2"]));
    expect(exit).not.toHaveBeenCalled();
    rerender(show([]));
    expect(exit).toHaveBeenCalledOnce();
  });
});

describe("StreamStage: botones de solo icono", () => {
  const list = () => screen.getByRole("list", { name: "Transmisiones activas" });

  it("la lista usa un ojo para ver o la vista previa y un ojo tachado para dejar de ver", () => {
    const { rerender } = render(show([]));
    iconButton("Ver la transmisión de Ana Ficticia", <EyeIcon />, { scope: list() });
    iconButton("Ver vista previa de tu pantalla", <EyeIcon />, { scope: list() });

    rerender(show(["u1", "u3"]));
    iconButton("Dejar de ver la transmisión de Ana Ficticia", <EyeOffIcon />, { scope: list() });
    iconButton("Dejar de ver tu pantalla", <EyeOffIcon />, { scope: list() });
  });

  it("el visor usa altavoz para escuchar, altavoz tachado para silenciar y ojo tachado para dejar de ver", () => {
    const audio = [{ ...streams[0]!, audio: true }];
    const { rerender } = render(show(["u1"], audio));
    const button = iconButton("Escuchar la transmisión de Ana Ficticia", <SpeakerIcon />);
    iconButton("Dejar de ver la transmisión de Ana Ficticia", <EyeOffIcon />, { scope: viewer("Pantalla de Ana Ficticia") });

    rerender(show(["u1"], audio, "u1"));
    expect(iconButton("Silenciar la transmisión de Ana Ficticia", <SpeakerOffIcon />)).toBe(button);
    expect(button.classList.contains("secondary")).toBe(true);
  });

  it("pantalla completa cambia icono y title al activarse, sin cambiar su nombre", () => {
    Object.defineProperty(document, "fullscreenEnabled", { configurable: true, value: true });
    let current: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => current });
    render(show(["u1"]));
    const name = "Pantalla completa de la transmisión de Ana Ficticia";
    const button = iconButton(name, <FullscreenIcon />);
    expect(button.getAttribute("aria-pressed")).toBe("false");

    current = viewer("Pantalla de Ana Ficticia");
    act(() => { document.dispatchEvent(new Event("fullscreenchange")); });
    expect(iconButton(name, <FullscreenExitIcon />, { title: "Salir de pantalla completa" })).toBe(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    current = null;
    Reflect.deleteProperty(document, "fullscreenEnabled");
  });

  it("«Ver todas» y «Dejar de ver todas» conservan el texto", () => {
    render(show(["u1", "u2"]));
    expect(screen.getByRole("button", { name: "Ver todas" }).textContent).toBe("Ver todas");
    expect(screen.getByRole("button", { name: "Dejar de ver todas" }).textContent).toBe("Dejar de ver todas");
  });
});
