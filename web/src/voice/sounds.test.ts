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
