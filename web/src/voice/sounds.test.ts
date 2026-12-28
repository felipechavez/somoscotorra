import { afterEach, describe, expect, it, vi } from "vitest";
import { createVoiceSoundTracker, diffParticipants, playVoiceSound, type VoiceSound } from "./sounds";

const u = (...ids: string[]) => ids.map((userId) => ({ userId }));

describe("diffParticipants", () => {
  it("detecta entradas y salidas ajenas", () => {
    expect(diffParticipants(u("a"), u("a", "b"), "a")).toEqual(["join"]);
    expect(diffParticipants(u("a", "b"), u("a"), "a")).toEqual(["leave"]);
    expect(diffParticipants(u("a", "b"), u("a", "c"), "a")).toEqual(["join", "leave"]);
  });
  it("ignora al usuario propio y los cambios sin diferencia", () => {
    expect(diffParticipants(u("b"), u("a", "b"), "a")).toEqual([]);
    expect(diffParticipants(u("a", "b"), u("b"), "a")).toEqual([]);
    expect(diffParticipants(u("a", "b"), u("b", "a"), "a")).toEqual([]);
  });
});

describe("createVoiceSoundTracker", () => {
  const setup = () => {
    const played: VoiceSound[] = [];
    return { played, update: createVoiceSoundTracker((s) => played.push(s)) };
  };
  const conn = (channelId = "c1") => ({ channelId, status: "connected" as const });

  it("suena al entrar el propio usuario pero no por los participantes ya presentes", () => {
    const { played, update } = setup();
    update({ channelId: "c1", status: "connecting" }, u("b"), "a");
    update(conn(), u("b", "a"), "a");
    expect(played).toEqual(["join"]);
  });
  it("suena por otros que entran y salen mientras se está conectado", () => {
    const { played, update } = setup();
    update(conn(), u("a"), "a");
    played.length = 0;
    update(conn(), u("a", "b"), "a");
    update(conn(), u("a"), "a");
    expect(played).toEqual(["join", "leave"]);
  });
  it("no suena sin sesión ni en otros canales", () => {
    const { played, update } = setup();
    update(null, u("b"), "a");
    update(null, u("b", "c"), "a");
    expect(played).toEqual([]);
  });
  it("suena al salir el propio usuario y al cambiar de canal", () => {
    const { played, update } = setup();
    update(conn("c1"), u("a"), "a");
    played.length = 0;
    update(conn("c2"), u("a", "b"), "a");
    expect(played).toEqual(["leave", "join"]);
    played.length = 0;
    update(null, [], "a");
    expect(played).toEqual(["leave"]);
  });
  it("no suena durante la reconexión propia", () => {
    const { played, update } = setup();
    update(conn(), u("a", "b"), "a");
    played.length = 0;
    update({ channelId: "c1", status: "reconnecting" }, u("a", "b"), "a");
    update(conn(), u("a", "b"), "a");
    expect(played).toEqual([]);
  });
});

describe("tracker: ensordecido y lista sin cargar", () => {
  const conn = { channelId: "c1", status: "connected" as const };
  it("ensordecido no suena nada pero mantiene la referencia", () => {
    const played: VoiceSound[] = [];
    const update = createVoiceSoundTracker((s) => played.push(s));
    update(conn, u("a"), "a", false);
    played.length = 0;
    update(conn, u("a", "b"), "a", true);
    update(conn, u("a", "b"), "a", false);
    update(null, [], "a", true);
    expect(played).toEqual([]);
  });
  it("la primera lista tras conectar sin snapshot no suena", () => {
    const played: VoiceSound[] = [];
    const update = createVoiceSoundTracker((s) => played.push(s));
    update(conn, null, "a");
    played.length = 0;
    update(conn, u("a", "b", "c"), "a");
    expect(played).toEqual([]);
    update(conn, u("a", "b"), "a");
    expect(played).toEqual(["leave"]);
  });
});

describe("playVoiceSound", () => {
  it("usa setSinkId con el altavoz elegido y reproduce aunque falle", async () => {
    const play = vi.fn(() => Promise.resolve());
    const setSinkId = vi.fn(() => Promise.reject(new Error("x")));
    vi.stubGlobal("Audio", vi.fn(function () { return { play, setSinkId, volume: 1 }; }));
    playVoiceSound("join", "altavoz1");
    await new Promise((r) => setTimeout(r, 0));
    expect(setSinkId).toHaveBeenCalledWith("altavoz1");
    expect(play).toHaveBeenCalledTimes(1);
    setSinkId.mockClear();
    playVoiceSound("join", "");
    expect(setSinkId).not.toHaveBeenCalled();
  });
  afterEach(() => vi.unstubAllGlobals());
  it("no lanza si el navegador bloquea la reproducción", async () => {
    const play = vi.fn(() => Promise.reject(new Error("NotAllowedError")));
    vi.stubGlobal("Audio", vi.fn(function () { return { play, volume: 1 }; }));
    expect(() => playVoiceSound("join")).not.toThrow();
    await Promise.resolve();
    expect(play).toHaveBeenCalled();
  });
  it("no lanza si Audio falla al construirse", () => {
    vi.stubGlobal("Audio", vi.fn(function () { throw new Error("sin audio"); }));
    expect(() => playVoiceSound("leave")).not.toThrow();
  });
});

describe("playVoiceSound: sonidos de silencio", () => {
  interface Fake { src: string; volume: number; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn>; setSinkId: (id: string) => Promise<void> }
  const stubAudio = () => {
    const made: Fake[] = [];
    const sinks: (() => void)[] = [];
    vi.stubGlobal("Audio", vi.fn(function (src: string) {
      const audio: Fake = {
        src, volume: 0, play: vi.fn(() => Promise.resolve()), pause: vi.fn(),
        setSinkId: () => new Promise<void>((resolve) => sinks.push(resolve)),
      };
      made.push(audio);
      return audio;
    }));
    return { made, sinks };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  afterEach(() => vi.unstubAllGlobals());

  it("usa cada archivo con su volumen; entrada y salida siguen a 0,5", () => {
    const { made } = stubAudio();
    for (const sound of ["mute", "unmute", "join", "leave", "deafen", "undeafen"] as const) playVoiceSound(sound);
    expect(made.map((a) => [a.src, a.volume])).toEqual([
      ["/sounds/sonido-off.mp3", 1], ["/sounds/sonido-on.mp3", 1], ["/sounds/entrada.wav", 0.5], ["/sounds/salida.wav", 0.5],
      ["/sounds/mute.mp3", 1], ["/sounds/unmute.mp3", 1],
    ]);
    expect(made.every((a) => a.play.mock.calls.length === 1)).toBe(true);
  });

  it("uno nuevo de silencio corta el anterior, sin cortar ni ser cortado por entrada y salida", () => {
    const { made } = stubAudio();
    playVoiceSound("mute");
    playVoiceSound("join");
    playVoiceSound("leave");
    expect(made[0]!.pause).not.toHaveBeenCalled();
    playVoiceSound("unmute");
    expect(made[0]!.pause).toHaveBeenCalledTimes(1);
    playVoiceSound("mute");
    expect(made[3]!.pause).toHaveBeenCalledTimes(1);
    expect(made[1]!.pause).not.toHaveBeenCalled();
    expect(made[2]!.pause).not.toHaveBeenCalled();
  });

  it("uno cortado mientras esperaba a setSinkId no arranca después", async () => {
    const { made, sinks } = stubAudio();
    playVoiceSound("mute", "altavoz1");
    playVoiceSound("join", "altavoz1");
    playVoiceSound("unmute", "altavoz1");
    sinks.forEach((resolve) => resolve());
    await flush();
    expect(made[0]!.play).not.toHaveBeenCalled();
    expect(made[1]!.play).toHaveBeenCalledTimes(1);
    expect(made[2]!.play).toHaveBeenCalledTimes(1);
  });

  it("el de ensordecer corta el de silencio y estos lo cortan a él, sin tocar entrada y salida", () => {
    const { made } = stubAudio();
    playVoiceSound("join");
    playVoiceSound("leave");
    playVoiceSound("mute");
    playVoiceSound("deafen");
    expect(made[2]!.pause).toHaveBeenCalledTimes(1);
    playVoiceSound("unmute");
    expect(made[3]!.pause).toHaveBeenCalledTimes(1);
    playVoiceSound("deafen");
    expect(made[4]!.pause).toHaveBeenCalledTimes(1);
    playVoiceSound("mute");
    expect(made[5]!.pause).toHaveBeenCalledTimes(1);
    playVoiceSound("join");
    expect(made[0]!.pause).not.toHaveBeenCalled();
    expect(made[1]!.pause).not.toHaveBeenCalled();
    expect(made[6]!.pause).not.toHaveBeenCalled();
  });

  it.each([
    ["mute", "deafen"],
    ["deafen", "unmute"],
    ["deafen", "undeafen"],
    ["undeafen", "mute"],
  ] as const)("«%s» cortado por «%s» mientras esperaba a setSinkId no arranca", async (first, second) => {
    const { made, sinks } = stubAudio();
    playVoiceSound(first, "altavoz1");
    playVoiceSound(second, "altavoz1");
    sinks.forEach((resolve) => resolve());
    await flush();
    expect(made[0]!.play).not.toHaveBeenCalled();
    expect(made[1]!.play).toHaveBeenCalledTimes(1);
  });

  it("el de volver a oír está en el mismo grupo de corte y no toca entrada y salida", () => {
    const { made } = stubAudio();
    playVoiceSound("join");
    playVoiceSound("leave");
    for (const sound of ["deafen", "undeafen", "mute", "undeafen", "unmute", "undeafen", "deafen"] as const) playVoiceSound(sound);
    playVoiceSound("join");
    expect(made.map((a) => a.pause.mock.calls.length)).toEqual([0, 0, 1, 1, 1, 1, 1, 1, 0, 0]);
  });
});
