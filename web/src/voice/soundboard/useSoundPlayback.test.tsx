import { act, cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaybackStore, soundPlayback } from "./playback";
import { soundboardSettings } from "./settings";
import { useSoundPlayback } from "./useSoundPlayback";

type FakePlayer = {
  playback: PlaybackStore;
  play: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn>;
  setVolume: ReturnType<typeof vi.fn>; setOutput: ReturnType<typeof vi.fn>;
  preview: ReturnType<typeof vi.fn>; stopPreview: ReturnType<typeof vi.fn>;
};

const fake = vi.hoisted(() => ({
  players: [] as unknown[],
  session: null as null | Record<string, unknown>,
  handlers: new Map<string, (payload: unknown) => void>(),
}));

vi.mock("./player", () => ({
  SoundPlayer: class {
    playback = new PlaybackStore();
    play = vi.fn(async () => undefined);
    stop = vi.fn(() => this.playback.set([]));
    close = vi.fn(() => this.playback.set([]));
    resume = vi.fn();
    setVolume = vi.fn();
    setOutput = vi.fn();
    preview = vi.fn(async () => true);
    stopPreview = vi.fn();
    constructor() {
      fake.players.push(this);
    }
  },
}));
vi.mock("../VoiceContext", () => ({ useVoice: () => ({ session: fake.session }) }));
vi.mock("../../realtime/RealtimeContext", () => ({
  useRealtimeEvent: (name: string, handler: (payload: unknown) => void) => fake.handlers.set(name, handler),
}));

const connected = { channelId: "c1", status: "connected", deafened: false, outputId: "" };
const players = () => fake.players as FakePlayer[];
const api: Partial<ReturnType<typeof useSoundPlayback>> = {};

function Probe() {
  const playback = useSoundPlayback();
  useEffect(() => {
    Object.assign(api, playback);
  });
  return null;
}

function setup(session: Record<string, unknown> | null = connected) {
  fake.session = session;
  const view = render(<Probe />);
  return {
    ...view,
    update(changes: Record<string, unknown> | null) {
      fake.session = changes === null ? null : { ...fake.session, ...changes };
      view.rerender(<Probe />);
    },
  };
}

const emit = (channelId = "c1", soundId = "a", userId: string | undefined = "u2") =>
  act(() => fake.handlers.get("SoundPlayed")!({ serverId: "s1", channelId, soundId, userId }));
/** La condición que el reproductor vuelve a mirar cuando el audio está listo. */
const allowedOf = (player: FakePlayer) => player.play.mock.calls[0]![2] as () => boolean;

afterEach(() => {
  cleanup();
  fake.players.length = 0;
  fake.handlers.clear();
  fake.session = null;
  soundboardSettings.setEnabled(true);
  soundboardSettings.setVolume(50);
  localStorage.clear();
});

describe("useSoundPlayback", () => {
  it("suena el evento del canal de la llamada, con el volumen guardado", () => {
    soundboardSettings.setVolume(30);
    setup();
    emit();
    expect(players()).toHaveLength(1);
    expect(players()[0]!.setVolume).toHaveBeenCalledWith(30);
    expect(players()[0]!.play).toHaveBeenCalledWith("s1", "a", expect.any(Function), "u2");
  });

  it.each([
    ["otro canal", {}, "c2"],
    ["ensordecido", { deafened: true }, "c1"],
    ["conectando", { status: "connecting" }, "c1"],
    ["reconectando", { status: "reconnecting" }, "c1"],
  ])("con %s no suena", (_name, changes, channelId) => {
    setup({ ...connected, ...changes });
    emit(channelId);
    expect(players()[0]!.play).not.toHaveBeenCalled();
  });

  it("sin llamada o desconectado no hay reproductor", () => {
    setup(null);
    emit();
    expect(players()).toHaveLength(0);
  });

  it("con los sonidos apagados no se pide reproducir (ni, por tanto, descargar)", () => {
    soundboardSettings.setEnabled(false);
    setup();
    emit();
    expect(players()[0]!.play).not.toHaveBeenCalled();
  });

  it("ensordecerse corta en el acto, también para lo que se está descargando", () => {
    const view = setup();
    emit();
    const allowed = allowedOf(players()[0]!);
    expect(allowed()).toBe(true);
    expect(players()[0]!.stop).not.toHaveBeenCalled();
    view.update({ deafened: true });
    expect(players()[0]!.stop).toHaveBeenCalledTimes(1);
    expect(allowed()).toBe(false);
    view.update({ deafened: false });
    expect(players()[0]!.stop).toHaveBeenCalledTimes(1);
    expect(players()[0]!.play).toHaveBeenCalledTimes(1);
  });

  it("apagar los sonidos corta y el volumen se aplica en vivo", () => {
    setup();
    emit();
    const player = players()[0]!;
    act(() => soundboardSettings.setVolume(10));
    expect(player.setVolume).toHaveBeenLastCalledWith(10);
    expect(player.stop).not.toHaveBeenCalled();
    act(() => soundboardSettings.setEnabled(false));
    expect(player.stop).toHaveBeenCalledTimes(1);
    expect(allowedOf(player)()).toBe(false);
  });

  it("cambiar de canal cierra el reproductor, y lo pendiente del anterior no vale", () => {
    const view = setup();
    emit();
    const first = players()[0]!;
    view.update({ channelId: "c2", status: "connecting" });
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(players()).toHaveLength(2);
    expect(allowedOf(first)()).toBe(false);
  });

  it.each([
    ["se sale de la llamada", null],
    ["la sesión se desconecta", { status: "disconnected" }],
  ])("cuando %s se cierra y se da de baja de las preferencias", (_name, change) => {
    const view = setup();
    const player = players()[0]!;
    view.update(change);
    expect(player.close).toHaveBeenCalledTimes(1);
    player.setVolume.mockClear();
    act(() => soundboardSettings.setVolume(5));
    expect(player.setVolume).not.toHaveBeenCalled();
    expect(players()).toHaveLength(1);
  });

  it("al desmontar se cierra", () => {
    const view = setup();
    view.unmount();
    expect(players()[0]!.close).toHaveBeenCalledTimes(1);
  });

  it("sigue al altavoz de la llamada", () => {
    const view = setup();
    view.update({ outputId: "altavoz-ficticio" });
    expect(players()[0]!.setOutput).toHaveBeenLastCalledWith("altavoz-ficticio");
    view.update({ channelId: "c2" });
    expect(players()[1]!.setOutput).toHaveBeenLastCalledWith("altavoz-ficticio");
  });

  it("resume llega al reproductor y sin llamada no falla", () => {
    const view = setup();
    api.resume!();
    expect(players()[0]!.resume).toHaveBeenCalledTimes(1);
    view.update(null);
    expect(() => api.resume!()).not.toThrow();
  });

  it("la escucha del alta va al reproductor, también con los sonidos apagados o reconectando", async () => {
    soundboardSettings.setEnabled(false);
    setup({ ...connected, status: "reconnecting" });
    const samples = new Float32Array(1);
    await expect(api.preview!(samples)).resolves.toBe(true);
    expect(players()[0]!.preview).toHaveBeenCalledExactlyOnceWith(samples);
    api.stopPreview!();
    expect(players()[0]!.stopPreview).toHaveBeenCalledTimes(1);
  });

  it("ensordecido no se escucha, y ensordecerse corta el reproductor", async () => {
    const view = setup();
    view.update({ deafened: true });
    expect(players()[0]!.stop).toHaveBeenCalledTimes(1);
    await expect(api.preview!(new Float32Array(1))).resolves.toBe(false);
    expect(players()[0]!.preview).not.toHaveBeenCalled();
  });

  it("la fuente de lo que suena es la misma al cambiar de canal y sigue al reproductor nuevo", () => {
    const view = setup();
    const source = api.playing!;
    const listener = vi.fn();
    source.subscribe(listener);
    const one = [{ id: 1, soundId: "a", startedAt: 0, durationMs: 1000 }];
    act(() => players()[0]!.playback.set(one));
    expect(source.getSnapshot()).toBe(one);
    view.update({ channelId: "c2" });
    expect(api.playing).toBe(source);
    expect(source.getSnapshot()).toEqual([]);
    act(() => players()[1]!.playback.set(one));
    expect(source.getSnapshot()).toBe(one);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("la fuente es la compartida con la lista de la sala", () => {
    setup();
    expect(api.playing).toBe(soundPlayback);
  });

  it.each([
    ["cambiar de canal", { channelId: "c2" }],
    ["ensordecerse", { deafened: true }],
    ["salir", null],
    ["la desconexión", { status: "disconnected" }],
  ])("con %s la fuente queda vacía", (_name, change) => {
    const view = setup();
    act(() => players()[0]!.playback.set([{ id: 1, soundId: "a", startedAt: 0, durationMs: 1000 }]));
    view.update(change);
    expect(api.playing!.getSnapshot()).toEqual([]);
  });

  it("al apagar los sonidos la fuente queda vacía", () => {
    setup();
    act(() => players()[0]!.playback.set([{ id: 1, soundId: "a", startedAt: 0, durationMs: 1000 }]));
    act(() => soundboardSettings.setEnabled(false));
    expect(api.playing!.getSnapshot()).toEqual([]);
  });

  it("sin llamada la escucha no puede sonar y detenerla no falla", async () => {
    setup(null);
    await expect(api.preview!(new Float32Array(1))).resolves.toBe(false);
    expect(() => api.stopPreview!()).not.toThrow();
  });
});
