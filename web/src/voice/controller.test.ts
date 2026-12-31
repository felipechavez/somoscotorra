import { EventEmitter } from "node:events";
import { DisconnectReason, RoomEvent, Track, type Room } from "livekit-client";
import { act, cleanup, render } from "@testing-library/react";
import { createElement, Fragment, StrictMode, useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { VoiceController, type VoiceTarget } from "./controller";
import { StreamStage } from "./StreamStage";

const stage = vi.hoisted(() => ({ controller: null as unknown }));
vi.mock("./VoiceContext", () => ({
  useVoice: () => {
    const c = stage.controller as VoiceController;
    return {
      session: useSyncExternalStore(c.subscribe, c.getSnapshot),
      watch: (id: string) => c.watch(id), unwatch: (id: string) => c.unwatch(id), watchAll: () => c.watchAll(),
      unwatchAll: () => c.unwatchAll(), listen: (id: string | null) => c.listen(id), attachVideo: c.attachVideo, attachStage: c.attachStage,
    };
  },
}));

/** Promesa que se resuelve o rechaza a mano. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Pista de captura propia: lo único que se comprueba es que se detiene (el indicador del navegador se apaga). */
class FakeMediaTrack {
  readyState: "live" | "ended" = "live";
  stop() {
    this.readyState = "ended";
  }
}

interface FakePublication {
  source: Track.Source;
  kind: Track.Kind;
  trackSid: string;
  isDesired: boolean;
  track?: { mediaStreamTrack?: FakeMediaTrack; attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn>; kind: Track.Kind; sid: string };
  setSubscribed: ReturnType<typeof vi.fn>;
}

class FakeRemote {
  trackPublications = new Map<string, FakePublication>();
  constructor(readonly identity: string, readonly name: string) {}
  getTrackPublication(source: Track.Source) {
    return [...this.trackPublications.values()].find((p) => p.source === source);
  }
}

/** Sala de LiveKit mínima: un EventEmitter con lo que usa el controlador. */
class FakeRoom extends EventEmitter {
  connectGate: ReturnType<typeof deferred<void>> | null = null;
  micGate: ReturnType<typeof deferred<void>> | null = null;
  micEnabled = false;
  micCalls: boolean[] = [];
  /** Al cortar el micrófono, falla y la pista sigue viva. */
  micDisableFails = false;
  micEnableError: Error | null = null;
  /** La apertura se queda a medias (captura o publicación en curso) hasta que se resuelve. */
  micOpenGate: ReturnType<typeof deferred<void>> | null = null;
  micPublishing = false;
  /** Al cortar, resuelve sin error y la pista sigue viva. */
  micDisableSilent = false;
  micTrack: FakeMediaTrack | null = null;
  connects = 0;
  canPlaybackAudio = true;
  connectOptions: unknown;
  disconnect = vi.fn(async () => undefined);
  remoteParticipants = new Map<string, FakeRemote>();
  /** Pistas de pantalla propias vivas. */
  screen: { video?: FakePublication; audio?: FakePublication } = {};
  /** Error al abrir el diálogo de pantalla (p. ej. cancelación). */
  screenError: Error | null = null;
  /** El navegador concede audio del sistema. */
  screenAudio = true;
  screenCalls: unknown[][] = [];
  localParticipant = {
    identity: "yo",
    name: "Yo",
    /** Permisos de publicación que dio LiveKit; undefined = sin restricciones conocidas. */
    permissions: undefined as { canPublish?: boolean; canPublishSources?: number[] } | undefined,
    setScreenShareEnabled: async (on: boolean, capture?: unknown, publish?: unknown) => {
      this.screenCalls.push([on, capture, publish]);
      if (on) {
        if (this.screenError) {
          // Como el SDK: avisa del fallo de captura antes de rechazar; la pantalla no tiene `kind`.
          this.emit(RoomEvent.MediaDevicesError, this.screenError, undefined);
          throw this.screenError;
        }
        const make = (source: Track.Source, kind: Track.Kind): FakePublication => ({
          source, kind, trackSid: `local-${source}`, isDesired: true, setSubscribed: vi.fn(),
          track: { mediaStreamTrack: new FakeMediaTrack(), attach: vi.fn(), detach: vi.fn(), kind, sid: `local-${source}` },
        });
        this.screen.video = make(Track.Source.ScreenShare, Track.Kind.Video);
        if (this.screenAudio) this.screen.audio = make(Track.Source.ScreenShareAudio, Track.Kind.Audio);
        this.emit(RoomEvent.LocalTrackPublished, this.screen.video);
        return this.screen.video;
      }
      for (const key of ["video", "audio"] as const) {
        const pub = this.screen[key];
        if (!pub) continue;
        pub.track!.mediaStreamTrack!.stop();
        delete this.screen[key];
        this.emit(RoomEvent.LocalTrackUnpublished, pub);
      }
      return undefined;
    },
    getTrackPublication: (source: Track.Source) =>
      source === Track.Source.Microphone ? (this.micTrack ? { track: { mediaStreamTrack: this.micTrack } } : undefined)
        : source === Track.Source.ScreenShare ? this.screen.video : source === Track.Source.ScreenShareAudio ? this.screen.audio : undefined,
    setMicrophoneEnabled: async (on: boolean) => {
      this.micCalls.push(on);
      // Como el SDK: con la publicación en curso, pedir silencio acaba resolviendo sin silenciar ni fallar.
      if (!on && this.micPublishing) return;
      if (on && this.micOpenGate) {
        this.micPublishing = true;
        await this.micOpenGate.promise;
        this.micPublishing = false;
      }
      if (!on && this.micDisableSilent) return;
      if (this.micGate && !on) await this.micGate.promise;
      if (!on && this.micDisableFails) throw new Error("no se pudo cortar");
      if (on && this.micEnableError) {
        this.emit(RoomEvent.MediaDevicesError, this.micEnableError, "audioinput");
        throw this.micEnableError;
      }
      this.micEnabled = on;
      if (on) this.micTrack = new FakeMediaTrack();
    },
    get isMicrophoneEnabled() {
      return room_(this).micEnabled;
    },
  };
  async connect(_url?: string, _token?: string, options?: unknown) {
    this.connectOptions = options;
    this.connects++;
    if (this.connectGate) await this.connectGate.promise;
  }
  getActiveDevice() {
    return undefined;
  }
  async switchActiveDevice() {
    return true;
  }
  async startAudio() {
    return undefined;
  }
}
const owners = new WeakMap<object, FakeRoom>();
const room_ = (participant: object) => owners.get(participant)!;

const A: VoiceTarget = { serverId: "s1", serverName: "Servidor", channelId: "ca", channelName: "sala-a" };
const B: VoiceTarget = { serverId: "s1", serverName: "Servidor", channelId: "cb", channelName: "sala-b" };

function setup(configure?: (room: FakeRoom, index: number) => void) {
  const rooms: FakeRoom[] = [];
  const api = {
    token: vi.fn(async () => ({ url: "ws://livekit.invalid", token: "prueba", room: "r", e2ee: false })),
    setMine: vi.fn<(serverId: string, selfMute: boolean, selfDeaf: boolean) => Promise<void>>(async () => undefined),
  };
  const controller = new VoiceController(api, () => {
    const room = new FakeRoom();
    owners.set(room.localParticipant, room);
    configure?.(room, rooms.length);
    rooms.push(room);
    return room as unknown as Room;
  });
  return { controller, api, rooms };
}

function audioTrack(id: string) {
  const element = document.createElement("audio");
  return {
    element,
    track: { kind: Track.Kind.Audio, sid: id, attach: () => element, detach: () => { element.remove(); return [element]; } },
  };
}

/** Simula lo que hace el SDK cuando el usuario pulsa «Dejar de compartir» en la barra del navegador. */
function endFromBrowser(room: FakeRoom) {
  const video = room.screen.video!;
  video.track!.mediaStreamTrack!.stop();
  delete room.screen.video;
  room.emit(RoomEvent.LocalTrackUnpublished, video);
}

/** Un participante remoto con su micrófono y, opcionalmente, una pantalla (con o sin audio). */
function addRemote(room: FakeRoom, identity: string, opts: { screen?: boolean; screenAudio?: boolean } = {}) {
  const remote = new FakeRemote(identity, `Nombre ${identity}`);
  const add = (source: Track.Source, kind: Track.Kind) => {
    const pub: FakePublication = {
      source, kind, trackSid: `${identity}-${source}`, isDesired: false,
      setSubscribed: vi.fn(function (this: FakePublication, value: boolean) { this.isDesired = value; }),
    };
    remote.trackPublications.set(pub.trackSid, pub);
    return pub;
  };
  const mic = add(Track.Source.Microphone, Track.Kind.Audio);
  const video = opts.screen ? add(Track.Source.ScreenShare, Track.Kind.Video) : undefined;
  const audio = opts.screenAudio ? add(Track.Source.ScreenShareAudio, Track.Kind.Audio) : undefined;
  room.remoteParticipants.set(identity, remote);
  room.emit(RoomEvent.ParticipantConnected, remote);
  return { remote, mic, video, audio };
}

/** El usuario abre la vista de transmisiones y esta se monta; devuelve la función que la desmonta. */
function showStage(controller: VoiceController) {
  controller.openStage();
  return controller.attachStage();
}

/** La pista llega (el servidor ya la suscribió): se emite TrackSubscribed como el SDK. */
function deliver(room: FakeRoom, remote: FakeRemote, pub: FakePublication) {
  const track = pub.kind === Track.Kind.Video
    ? { kind: Track.Kind.Video, sid: pub.trackSid, attach: vi.fn(), detach: vi.fn() }
    : audioTrack(pub.trackSid).track;
  pub.track = track as FakePublication["track"];
  room.emit(RoomEvent.TrackSubscribed, track, pub, remote);
  return track;
}

function subscribe(room: FakeRoom, id: string) {
  const { element, track } = audioTrack(id);
  room.emit(RoomEvent.TrackSubscribed, track, { trackSid: id }, { identity: "otro" });
  return element;
}

let live: VoiceController[] = [];
afterEach(() => {
  for (const c of live) c.detach();
  live = [];
  vi.useRealTimers();
  document.body.replaceChildren();
});
function start(configure?: (room: FakeRoom, index: number) => void) {
  const s = setup(configure);
  live.push(s.controller);
  return s;
}

describe("VoiceController: entrada y cambio de canal", () => {
  it("un cambio rápido de canal descarta el connect tardío y desconecta la sala sobrante", async () => {
    const gate = deferred();
    const { controller, rooms } = start((room, i) => {
      if (i === 0) room.connectGate = gate;
    });

    const first = controller.join(A);
    await vi.waitFor(() => expect(rooms[0]?.connects).toBe(1));
    const second = controller.join(B);
    await vi.waitFor(() => expect(rooms).toHaveLength(2));
    gate.resolve();
    await Promise.all([first, second]);

    expect(rooms[0]!.disconnect).toHaveBeenCalled();
    expect(rooms[0]!.listenerCount(RoomEvent.Disconnected)).toBe(0);
    expect(rooms[1]!.disconnect).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({ channelId: "cb", status: "connected" });
  });

  it("un token que llega tarde de un canal anterior no crea sala", async () => {
    const slow = deferred<{ url: string; token: string; room: string; e2ee: boolean }>();
    const { controller, api, rooms } = start();
    api.token.mockImplementationOnce(() => slow.promise);

    const first = controller.join(A);
    await vi.waitFor(() => expect(api.token).toHaveBeenCalledTimes(1));
    await controller.join(B);
    slow.resolve({ url: "ws://livekit.invalid", token: "tarde", room: "r", e2ee: false });
    await first;

    expect(rooms).toHaveLength(1);
    expect(controller.getSnapshot()?.channelId).toBe("cb");
  });

  it("volver a pulsar el canal en el que ya estás no hace nada", async () => {
    const { controller, api } = start();
    await controller.join(A);
    await controller.join(A);
    expect(api.token).toHaveBeenCalledTimes(1);
  });

  it("al cambiar de canal o volver a entrar se hereda el silencio: el micrófono sigue cerrado", async () => {
    const { controller, api, rooms } = start();
    await controller.join(A);
    controller.toggleMute();
    await vi.waitFor(() => expect(controller.getSnapshot()?.muted).toBe(true));

    await controller.join(B);
    expect(controller.getSnapshot()).toMatchObject({ channelId: "cb", status: "connected", muted: true });
    expect(rooms[1]!.micCalls).toEqual([]);
    await vi.waitFor(() => expect(api.setMine).toHaveBeenLastCalledWith("s1", true, false));
  });

  it("sin micrófono entra solo escuchando y se anuncia silenciado", async () => {
    const denied = Object.assign(new Error("x"), { name: "NotAllowedError" });
    const { controller, api } = start((room) => {
      room.micEnableError = denied;
    });
    await controller.join(A);
    expect(controller.getSnapshot()).toMatchObject({ status: "connected", listenOnly: true, muted: true });
    expect(controller.getSnapshot()?.notice).toMatch(/solo escuchando/);
    await vi.waitFor(() => expect(api.setMine).toHaveBeenCalledWith("s1", true, false));
  });
});

describe("VoiceController: aviso de estado a la API", () => {
  it("envía siempre el último estado deseado y reintenta ante 409 y 429", async () => {
    vi.useFakeTimers();
    const { controller, api } = start();
    api.setMine
      .mockRejectedValueOnce(new ApiError(409, "Conflicto", ""))
      .mockRejectedValueOnce(new ApiError(429, "Límite", ""));
    await controller.join(A);

    controller.toggleMute();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.setMine).toHaveBeenCalledTimes(1);
    expect(api.setMine).toHaveBeenLastCalledWith("s1", true, false);

    // Mientras espera el reintento cambia el estado deseado: el siguiente envío ya lleva el nuevo.
    controller.toggleDeafen();
    await vi.advanceTimersByTimeAsync(500);
    expect(api.setMine).toHaveBeenCalledTimes(2);
    expect(api.setMine).toHaveBeenLastCalledWith("s1", true, true);

    await vi.advanceTimersByTimeAsync(5000);
    expect(api.setMine).toHaveBeenCalledTimes(3);
    expect(api.setMine).toHaveBeenLastCalledWith("s1", true, true);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(api.setMine).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot()?.notice).toBeNull();
  });

  it("si agota los reintentos avisa al usuario y no deja el estado local incoherente", async () => {
    vi.useFakeTimers();
    const { controller, api } = start();
    api.setMine.mockRejectedValue(new ApiError(500, "Error", "fallo"));
    await controller.join(A);

    controller.toggleMute();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.setMine).toHaveBeenCalledTimes(8);
    expect(controller.getSnapshot()).toMatchObject({ muted: true });
    expect(controller.getSnapshot()?.notice).toMatch(/No se pudo avisar/);
  });
});

describe("VoiceController: silenciar y ensordecer", () => {
  it("ensordecer silencia el audio remoto y el micrófono; al quitarlo se restaura el silencio previo", async () => {
    const { controller, rooms, api } = start();
    await controller.join(A);
    const room = rooms[0]!;
    const element = subscribe(room, "T1");
    expect(element.muted).toBe(false);

    controller.toggleMute();
    await vi.waitFor(() => expect(controller.getSnapshot()?.muted).toBe(true));
    controller.toggleDeafen();
    await vi.waitFor(() => expect(controller.getSnapshot()?.deafened).toBe(true));
    expect(element.muted).toBe(true);
    expect(room.micEnabled).toBe(false);
    await vi.waitFor(() => expect(api.setMine).toHaveBeenLastCalledWith("s1", true, true));

    // Una pista que llega estando ensordecido también nace silenciada.
    expect(subscribe(room, "T2").muted).toBe(true);

    controller.toggleDeafen();
    await vi.waitFor(() => expect(controller.getSnapshot()?.deafened).toBe(false));
    expect(element.muted).toBe(false);
    expect(controller.getSnapshot()?.muted).toBe(true);
    expect(room.micEnabled).toBe(false);
    await vi.waitFor(() => expect(api.setMine).toHaveBeenLastCalledWith("s1", true, false));
  });

  it("ensordecer corta el audio remoto sin esperar al micrófono", async () => {
    const { controller, rooms } = start();
    await controller.join(A);
    const room = rooms[0]!;
    const element = subscribe(room, "T1");
    room.micGate = deferred();

    controller.toggleDeafen();
    await vi.waitFor(() => expect(element.muted).toBe(true));
    expect(room.micEnabled).toBe(true); // el micrófono aún no se ha cortado
    room.micGate.resolve();
    await vi.waitFor(() => expect(room.micEnabled).toBe(false));
  });

  it("si no se puede cortar el micrófono no se anuncia un silencio falso y se deshace el cambio", async () => {
    const { controller, rooms, api } = start();
    await controller.join(A);
    const room = rooms[0]!;
    const element = subscribe(room, "T1");
    room.micDisableFails = true;

    controller.toggleDeafen();
    await vi.waitFor(() => expect(controller.getSnapshot()?.notice).toMatch(/sigue activo/));
    expect(controller.getSnapshot()).toMatchObject({ muted: false, deafened: false });
    expect(element.muted).toBe(false);
    await vi.waitFor(() => expect(api.setMine).toHaveBeenLastCalledWith("s1", false, false));
    expect(api.setMine).not.toHaveBeenCalledWith("s1", true, expect.anything());
  });
});

describe("VoiceController: cierre", () => {
  it("terminate (pierde el servidor o el canal) deja el aviso, sin volver a entrar", async () => {
    const { controller, api, rooms } = start();
    await controller.join(A);
    controller.terminate("Has perdido el acceso.");

    expect(controller.getSnapshot()).toMatchObject({ status: "disconnected", canRetry: false, error: "Has perdido el acceso." });
    expect(rooms[0]!.disconnect).toHaveBeenCalled();
    controller.retry();
    expect(api.token).toHaveBeenCalledTimes(1);
  });

  it("una desconexión con motivo informa, no reconecta sola y permite volver a entrar", async () => {
    const { controller, api, rooms } = start();
    await controller.join(A);
    rooms[0]!.emit(RoomEvent.Disconnected, DisconnectReason.PARTICIPANT_REMOVED);

    expect(controller.getSnapshot()).toMatchObject({ status: "disconnected", canRetry: true });
    expect(controller.getSnapshot()?.error).toMatch(/sacado/);
    expect(api.token).toHaveBeenCalledTimes(1);

    controller.retry();
    await vi.waitFor(() => expect(controller.getSnapshot()?.status).toBe("connected"));
    expect(api.token).toHaveBeenCalledTimes(2);
  });

  it("un fallo de connect informa y deja volver a entrar", async () => {
    const { controller } = start((room) => {
      room.connectGate = deferred();
      room.connectGate.promise.catch(() => undefined);
      room.connectGate.reject(new Error("sin red"));
    });
    await controller.join(A);
    expect(controller.getSnapshot()).toMatchObject({ status: "disconnected", canRetry: true });
    expect(controller.getSnapshot()?.error).toMatch(/No se pudo conectar/);
  });

  it("leave desconecta la sala, quita la sesión y limpia los <audio>", async () => {
    const { controller, rooms } = start();
    await controller.join(A);
    subscribe(rooms[0]!, "T1");
    expect(document.querySelectorAll("[data-voice-audio] audio")).toHaveLength(1);

    controller.leave();
    await vi.waitFor(() => expect(rooms[0]!.disconnect).toHaveBeenCalled());
    expect(controller.getSnapshot()).toBeNull();
    expect(document.querySelectorAll("[data-voice-audio] audio")).toHaveLength(0);
  });

  it("al quitar una pista (TrackUnsubscribed) se retira su <audio>", async () => {
    const { controller, rooms } = start();
    await controller.join(A);
    const { track } = audioTrack("T9");
    const element = track.attach();
    document.body.appendChild(element);
    rooms[0]!.emit(RoomEvent.TrackUnsubscribed, track, { trackSid: "T9" });
    expect(element.isConnected).toBe(false);
  });
});

describe("VoiceController: nombres", () => {
  it("updateNames actualiza canal y servidor solo si son los de la sesión", async () => {
    const { controller } = start();
    await controller.join(A);
    controller.updateNames({ serverId: "s1", channelId: "ca", channelName: "nuevo" });
    controller.updateNames({ serverId: "s1", serverName: "Otro nombre" });
    controller.updateNames({ serverId: "s1", channelId: "otro", channelName: "ignorado" });
    controller.updateNames({ serverId: "s2", serverName: "ignorado" });
    expect(controller.getSnapshot()).toMatchObject({ channelName: "nuevo", serverName: "Otro nombre" });
  });
});

describe("VoiceController: pantalla compartida", () => {
  const connected = async (configure?: (room: FakeRoom) => void) => {
    const s = start((room) => configure?.(room));
    await s.controller.join(A);
    return { ...s, room: s.rooms[0]! };
  };

  it("entra con suscripción manual y la Room se crea con las opciones por defecto del controlador", async () => {
    const { room } = await connected();
    expect(room.connectOptions).toEqual({ autoSubscribe: false });
  });

  it("compartir publica con audio, detalle y simulcast; dejar de compartir detiene la captura", async () => {
    const { controller, room } = await connected();
    await controller.toggleScreenShare();

    expect(controller.getSnapshot()).toMatchObject({ screenSharing: true, screenPending: false, screenNotice: null });
    const [on, capture, publish] = room.screenCalls[0] as [boolean, Record<string, unknown>, { simulcast: boolean; screenShareSimulcastLayers: unknown[] }];
    expect(on).toBe(true);
    expect(capture).toMatchObject({ audio: true, contentHint: "detail" });
    expect(publish.simulcast).toBe(true);
    expect(publish.screenShareSimulcastLayers.length).toBeGreaterThan(0);
    expect(controller.getSnapshot()?.streams).toEqual([{ userId: "yo", name: "Yo", local: true, audio: true, live: true }]);
    const tracks = [room.screen.video!.track!.mediaStreamTrack!, room.screen.audio!.track!.mediaStreamTrack!];

    await controller.toggleScreenShare();
    expect(controller.getSnapshot()).toMatchObject({ screenSharing: false, streams: [] });
    expect(tracks.map((t) => t.readyState)).toEqual(["ended", "ended"]);
  });

  it("si el navegador no da audio del sistema se publica solo el vídeo y se avisa con discreción", async () => {
    const { controller, room } = await connected((r) => {
      r.screenAudio = false;
    });
    await controller.toggleScreenShare();
    expect(controller.getSnapshot()).toMatchObject({ screenSharing: true, streams: [{ audio: false }] });
    expect(controller.getSnapshot()?.screenNotice).toMatch(/solo el vídeo/);
    expect(controller.getSnapshot()?.error).toBeNull();
    expect(room.screen.audio).toBeUndefined();
  });

  it("cancelar el diálogo del navegador no es un error ni deja aviso", async () => {
    const { controller } = await connected((r) => {
      r.screenError = Object.assign(new Error("cancelado"), { name: "NotAllowedError" });
    });
    await controller.toggleScreenShare();
    expect(controller.getSnapshot()).toMatchObject({ screenSharing: false, screenPending: false, screenNotice: null, error: null, status: "connected" });
    // Tampoco es un fallo del micrófono, que sigue abierto.
    expect(controller.getSnapshot()).toMatchObject({ notice: null, listenOnly: false, muted: false });
  });

  it("un error del micrófono con la sala conectada deja el aviso de micrófono", async () => {
    const { controller, room } = await connected();
    room.emit(RoomEvent.MediaDevicesError, Object.assign(new Error("x"), { name: "NotAllowedError" }), "audioinput");
    expect(controller.getSnapshot()?.notice).toMatch(/permiso para usar el micrófono/);
  });

  it("un fallo real al iniciar deja un aviso discreto y se puede reintentar", async () => {
    const { controller, room } = await connected((r) => {
      r.screenError = Object.assign(new Error("x"), { name: "NotReadableError" });
    });
    await controller.toggleScreenShare();
    expect(controller.getSnapshot()?.screenNotice).toMatch(/No se pudo compartir/);
    expect(controller.getSnapshot()?.error).toBeNull();
    expect(controller.getSnapshot()?.notice).toBeNull();

    room.screenError = null;
    await controller.toggleScreenShare();
    expect(controller.getSnapshot()).toMatchObject({ screenSharing: true, screenNotice: null });
  });

  it("si el usuario deja de compartir desde la barra del navegador, la interfaz se actualiza y se corta también el audio", async () => {
    const { controller, room } = await connected();
    await controller.toggleScreenShare();
    const audio = room.screen.audio!.track!.mediaStreamTrack!;

    endFromBrowser(room);
    await vi.waitFor(() => expect(controller.getSnapshot()?.screenSharing).toBe(false));
    expect(controller.getSnapshot()?.streams).toEqual([]);
    expect(audio.readyState).toBe("ended");
    expect(room.screen.audio).toBeUndefined();
  });

  it("solo se suscribe al vídeo y al audio de pantalla de quien se está mirando; el micrófono siempre", async () => {
    const { controller, room } = await connected();
    const ana = addRemote(room, "ana", { screen: true, screenAudio: true });
    const beto = addRemote(room, "beto", { screen: true });

    expect(ana.mic.isDesired).toBe(true);
    expect(beto.mic.isDesired).toBe(true);
    for (const pub of [ana.video!, ana.audio!, beto.video!]) expect(pub.isDesired).toBe(false);
    expect(controller.getSnapshot()?.streams.map((s) => s.userId)).toEqual(["ana", "beto"]);
    expect(controller.getSnapshot()?.watching).toEqual([]);

    controller.watch("ana");
    expect(controller.getSnapshot()?.watching).toEqual(["ana"]);
    expect([ana.video!.isDesired, ana.audio!.isDesired, beto.video!.isDesired]).toEqual([true, true, false]);

    // Cambiar de transmisión suelta la anterior y pide la nueva.
    controller.unwatch("ana");
    controller.watch("beto");
    expect([ana.video!.isDesired, ana.audio!.isDesired, beto.video!.isDesired]).toEqual([false, false, true]);

    controller.unwatch("beto");
    expect([ana.video!.isDesired, ana.audio!.isDesired, beto.video!.isDesired]).toEqual([false, false, false]);
    expect(ana.mic.isDesired).toBe(true);
    // El micrófono no se pide dos veces.
    expect(ana.mic.setSubscribed).toHaveBeenCalledTimes(1);
  });

  it("no se puede mirar una transmisión que no existe, y mirar la propia no suscribe nada", async () => {
    const { controller, room } = await connected();
    const ana = addRemote(room, "ana", { screen: true });
    controller.watch("fantasma");
    expect(controller.getSnapshot()?.watching).toEqual([]);

    await controller.toggleScreenShare();
    controller.watch("yo");
    expect(controller.getSnapshot()?.watching).toEqual(["yo"]);
    expect(ana.video!.setSubscribed).not.toHaveBeenCalled();
  });

  it("si la transmisión que se miraba termina, se deja de mirar y se suelta el vídeo", async () => {
    const { controller, room } = await connected();
    const ana = addRemote(room, "ana", { screen: true, screenAudio: true });
    controller.watch("ana");
    const sink = document.createElement("video");
    const release = controller.attachVideo("ana", sink);
    const track = deliver(room, ana.remote, ana.video!);
    expect(track.attach).toHaveBeenCalledWith(sink);
    expect(controller.getSnapshot()?.streams[0]).toMatchObject({ userId: "ana", live: true });

    ana.remote.trackPublications.delete(ana.video!.trackSid);
    ana.remote.trackPublications.delete(ana.audio!.trackSid);
    room.emit(RoomEvent.TrackUnpublished, ana.video!, ana.remote);
    expect(controller.getSnapshot()).toMatchObject({ watching: [], streams: [] });
    release();
    expect(track.detach).toHaveBeenCalledWith(sink);
  });

  it("el vídeo se pinta en el elemento aunque este se monte antes de que llegue la pista", async () => {
    const { controller, room } = await connected();
    const ana = addRemote(room, "ana", { screen: true });
    controller.watch("ana");
    const sink = document.createElement("video");
    controller.attachVideo("ana", sink);
    expect(controller.getSnapshot()?.streams[0]?.live).toBe(false);

    const track = deliver(room, ana.remote, ana.video!);
    expect(track.attach).toHaveBeenCalledWith(sink);
    expect(controller.getSnapshot()?.streams[0]?.live).toBe(true);
  });

  it("el audio de la pantalla se reproduce al verla y ensordecer lo silencia, junto al resto", async () => {
    const { controller, room } = await connected();
    const ana = addRemote(room, "ana", { screen: true, screenAudio: true });
    controller.watch("ana");
    const mic = deliver(room, ana.remote, ana.mic);
    const screenAudio = deliver(room, ana.remote, ana.audio!);
    const elements = [...document.querySelectorAll<HTMLAudioElement>("[data-voice-audio] audio")];
    // audioTrack().attach devuelve su propio elemento: se comprueba contra el contenedor oculto.
    expect(elements).toHaveLength(2);
    expect(elements.every((e) => !e.muted)).toBe(true);
    expect(mic.sid).not.toBe(screenAudio.sid);

    controller.toggleDeafen();
    await vi.waitFor(() => expect(controller.getSnapshot()?.deafened).toBe(true));
    expect(elements.every((e) => e.muted)).toBe(true);

    // Un audio de pantalla que llega estando ensordecido nace silenciado.
    controller.unwatch("ana");
    const beto = addRemote(room, "beto", { screen: true, screenAudio: true });
    controller.watch("beto");
    deliver(room, beto.remote, beto.audio!);
    const all = [...document.querySelectorAll<HTMLAudioElement>("[data-voice-audio] audio")];
    // Al dejar de ver a ana su audio de pantalla se suelta ya; quedan su micrófono y el audio de pantalla de beto.
    expect(all).toHaveLength(2);
    expect(all.every((e) => e.muted)).toBe(true);
  });

  it("«Ver» antes de entrar abre la transmisión en cuanto la sala la publica", async () => {
    const { controller, rooms } = start();
    const joining = controller.join(A, "ana");
    await vi.waitFor(() => expect(rooms).toHaveLength(1));
    // La transmisión ya existía al entrar: aparece con el primer ParticipantConnected.
    const room = rooms[0]!;
    addRemote(room, "ana", { screen: true });
    await joining;
    expect(controller.getSnapshot()?.watching).toEqual(["ana"]);
    expect(room.remoteParticipants.get("ana")!.getTrackPublication(Track.Source.ScreenShare)).toMatchObject({ isDesired: true });
  });

  it.each([
    ["watch", (c: VoiceController) => c.watch("beto")],
    ["unwatch", (c: VoiceController) => c.unwatch("beto")],
    ["watchAll", (c: VoiceController) => c.watchAll()],
    ["unwatchAll", (c: VoiceController) => c.unwatchAll()],
    ["listen", (c: VoiceController) => c.listen(null)],
  ])("elegir con %s cancela el «Ver» pendiente: no se abre solo después", async (_name, choose) => {
    const { controller, rooms } = start();
    const joining = controller.join(A, "ana");
    await vi.waitFor(() => expect(rooms).toHaveLength(1));
    const room = rooms[0]!;
    addRemote(room, "beto", { screen: true });
    await joining;

    choose(controller);
    const ana = addRemote(room, "ana", { screen: true, screenAudio: true });
    // La vista sigue abierta y puede mostrarla, pero ya no es la pedida: no se le da el audio.
    expect(controller.getSnapshot()?.listening).not.toBe("ana");
    expect(ana.audio!.setSubscribed).not.toHaveBeenCalled();
  });

  describe("varias transmisiones a la vez", () => {
    const twoStreams = async () => {
      const s = await connected();
      const ana = addRemote(s.room, "ana", { screen: true, screenAudio: true });
      const beto = addRemote(s.room, "beto", { screen: true, screenAudio: true });
      const all = [ana.video!, ana.audio!, beto.video!, beto.audio!];
      return { ...s, ana, beto, all };
    };

    it("mirar una segunda no quita la primera y el mismo array se conserva si nada cambia", async () => {
      const { controller, room, all } = await twoStreams();
      controller.watch("ana");
      controller.watch("beto");
      const watching = controller.getSnapshot()!.watching;
      expect(watching).toEqual(["ana", "beto"]);
      expect(all.map((p) => p.isDesired)).toEqual([true, false, true, true]);

      controller.watchAll();
      addRemote(room, "carla", { screen: true });
      expect(controller.getSnapshot()!.watching).toBe(watching);
      for (const pub of [all[0]!, all[2]!]) expect(pub.setSubscribed).toHaveBeenCalledTimes(1);
    });

    it("ver todas incluye la vista previa propia y dejar de ver todas suelta las suscripciones", async () => {
      const { controller, ana, all } = await twoStreams();
      await controller.toggleScreenShare();
      controller.watch("beto");
      controller.watchAll();
      expect(controller.getSnapshot()?.watching).toEqual(["beto", "yo", "ana"]);
      // Vídeo de todas; audio solo el de la que ya sonaba.
      expect(all.map((p) => p.isDesired)).toEqual([true, false, true, true]);

      controller.unwatchAll();
      expect(controller.getSnapshot()?.watching).toEqual([]);
      expect(all.map((p) => p.isDesired)).toEqual([false, false, false, false]);
      expect(ana.mic.isDesired).toBe(true);
    });

    it("dejar de ver una mantiene la otra sin volver a suscribirla", async () => {
      const { controller, ana, beto } = await twoStreams();
      controller.watchAll();
      controller.listen("beto");
      controller.unwatch("ana");
      expect(controller.getSnapshot()?.watching).toEqual(["beto"]);
      expect([ana.video!.isDesired, ana.audio!.isDesired]).toEqual([false, false]);
      for (const pub of [beto.video!, beto.audio!]) expect(pub.setSubscribed).toHaveBeenCalledTimes(1);
    });

    it("si una termina, sale solo ella y la otra sigue sin cortes ni resuscripción", async () => {
      const { controller, room, ana, beto } = await twoStreams();
      controller.watchAll();
      controller.listen("beto");
      const sink = document.createElement("video");
      controller.attachVideo("beto", sink);
      const track = deliver(room, beto.remote, beto.video!);
      const calls = [beto.video!, beto.audio!].map((p) => p.setSubscribed.mock.calls.length);

      ana.remote.trackPublications.delete(ana.video!.trackSid);
      ana.remote.trackPublications.delete(ana.audio!.trackSid);
      room.emit(RoomEvent.TrackUnpublished, ana.video!, ana.remote);

      expect(controller.getSnapshot()?.watching).toEqual(["beto"]);
      expect([beto.video!, beto.audio!].map((p) => p.setSubscribed.mock.calls.length)).toEqual(calls);
      expect(track.detach).not.toHaveBeenCalled();
    });
  });

  describe("audio de las transmisiones: suena como máximo una", () => {
    const setupAudio = async () => {
      const s = await connected();
      const ana = addRemote(s.room, "ana", { screen: true, screenAudio: true });
      const beto = addRemote(s.room, "beto", { screen: true, screenAudio: true });
      const mudo = addRemote(s.room, "mudo", { screen: true });
      const untouched = () => [ana.mic, ana.video!, beto.mic, beto.video!, mudo.video!].map((p) => p.setSubscribed.mock.calls.length);
      const audios = () => [ana.audio!.isDesired, beto.audio!.isDesired];
      const listening = () => s.controller.getSnapshot()?.listening;
      return { ...s, ana, beto, mudo, untouched, audios, listening };
    };
    const screenElements = () => document.querySelectorAll("[data-voice-audio] audio").length;

    it("«Ver todas» no escucha ninguna; elegir una y cambiar a otra no toca vídeos ni micrófonos", async () => {
      const { controller, untouched, audios, listening } = await setupAudio();
      controller.watchAll();
      expect(listening()).toBeNull();
      expect(audios()).toEqual([false, false]);
      const before = untouched();

      controller.listen("ana");
      expect(audios()).toEqual([true, false]);
      controller.listen("beto");
      expect(audios()).toEqual([false, true]);
      controller.watchAll();
      expect(listening()).toBe("beto");
      controller.listen(null);
      expect(audios()).toEqual([false, false]);
      expect(untouched()).toEqual(before);
    });

    it("«Ver» da el audio a la abierta; una sin audio no se lo quita a la que suena", async () => {
      const { controller, audios, listening } = await setupAudio();
      controller.watch("ana");
      expect(listening()).toBe("ana");
      controller.watch("beto");
      expect(audios()).toEqual([false, true]);
      controller.watch("mudo");
      expect(listening()).toBe("beto");
      // «Ver» sobre una ya abierta también la elige.
      controller.watch("ana");
      expect(audios()).toEqual([true, false]);
    });

    it("sin ninguna sonando, la abierta sin audio queda elegida y suena cuando publica su pista", async () => {
      const { controller, room, mudo, listening } = await setupAudio();
      controller.watch("mudo");
      expect(listening()).toBe("mudo");
      const late: FakePublication = {
        source: Track.Source.ScreenShareAudio, kind: Track.Kind.Audio, trackSid: "mudo-tarde", isDesired: false,
        setSubscribed: vi.fn(function (this: FakePublication, value: boolean) { this.isDesired = value; }),
      };
      mudo.remote.trackPublications.set(late.trackSid, late);
      room.emit(RoomEvent.TrackPublished, late, mudo.remote);
      expect(late.isDesired).toBe(true);
    });

    it("si la que suena termina o se deja de ver, no se elige otra", async () => {
      const { controller, room, ana, audios, listening } = await setupAudio();
      controller.watchAll();
      controller.listen("beto");
      controller.unwatch("beto");
      expect(listening()).toBeNull();
      expect(audios()).toEqual([false, false]);

      controller.listen("ana");
      ana.remote.trackPublications.delete(ana.video!.trackSid);
      ana.remote.trackPublications.delete(ana.audio!.trackSid);
      room.emit(RoomEvent.TrackUnpublished, ana.video!, ana.remote);
      expect(listening()).toBeNull();
    });

    it("la propia y las que no se miran no se pueden escuchar", async () => {
      const { controller, listening } = await setupAudio();
      await controller.toggleScreenShare();
      controller.listen("ana");
      expect(listening()).toBeNull();
      controller.watchAll();
      controller.listen("yo");
      expect(listening()).toBeNull();
      controller.listen("ana");
      controller.watch("yo");
      expect(listening()).toBe("ana");
    });

    it("un audio que llega tarde de una pista ya soltada no suena", async () => {
      const { controller, room, ana } = await setupAudio();
      controller.watch("ana");
      controller.listen(null);
      deliver(room, ana.remote, ana.audio!);
      expect(screenElements()).toBe(0);
      expect(ana.audio!.isDesired).toBe(false);
    });

    it("silenciar y volver a escuchar con la pista aún presente la recupera, y ensordecido nace silenciada", async () => {
      const { controller, room, ana } = await setupAudio();
      controller.watch("ana");
      deliver(room, ana.remote, ana.audio!);
      controller.listen(null);
      expect(screenElements()).toBe(0);
      controller.toggleDeafen();
      await vi.waitFor(() => expect(controller.getSnapshot()?.deafened).toBe(true));
      controller.listen("ana");
      expect(screenElements()).toBe(1);
      expect(document.querySelector<HTMLAudioElement>("[data-voice-audio] audio")!.muted).toBe(true);
    });

    /** Pista cuyo elemento el SDK ya soltó antes de avisar: `detach()` sin argumentos no devuelve nada. */
    const detachedTrack = (sid: string) => {
      const element = document.createElement("audio");
      return { element, track: { kind: Track.Kind.Audio, sid, attach: () => element, detach: () => [] as HTMLAudioElement[] } };
    };

    it("al retirarse una pista que el SDK ya soltó, su elemento no queda huérfano", async () => {
      const { controller, room, ana } = await setupAudio();
      controller.watch("ana");
      for (let i = 0; i < 3; i++) {
        const { track } = detachedTrack(ana.audio!.trackSid);
        ana.audio!.track = track as unknown as FakePublication["track"];
        room.emit(RoomEvent.TrackSubscribed, track, ana.audio!, ana.remote);
        controller.listen(null);
        controller.listen("ana");
        room.emit(RoomEvent.TrackUnsubscribed, track, ana.audio!, ana.remote);
        expect(screenElements()).toBe(0);
      }
    });

    it("retirar la pista vieja después de llegar la nueva (mismo sid) deja la nueva", async () => {
      const { controller, room, ana } = await setupAudio();
      controller.watch("ana");
      const old = detachedTrack(ana.audio!.trackSid);
      const next = detachedTrack(ana.audio!.trackSid);
      room.emit(RoomEvent.TrackSubscribed, old.track, ana.audio!, ana.remote);
      room.emit(RoomEvent.TrackSubscribed, next.track, ana.audio!, ana.remote);
      room.emit(RoomEvent.TrackUnsubscribed, old.track, ana.audio!, ana.remote);
      expect([...document.querySelectorAll("[data-voice-audio] audio")]).toEqual([next.element]);

      controller.listen(null);
      expect(screenElements()).toBe(0);
    });

    it("salir o cambiar de canal limpia lo que se escuchaba", async () => {
      const { controller, listening } = await setupAudio();
      controller.watch("ana");
      await controller.join(B);
      expect(listening()).toBeNull();
    });
  });

  describe("vista de transmisiones abierta", () => {
    const twoStreams = async () => {
      const s = await connected();
      const ana = addRemote(s.room, "ana", { screen: true, screenAudio: true });
      const beto = addRemote(s.room, "beto", { screen: true, screenAudio: true });
      const state = () => s.controller.getSnapshot()!;
      return { ...s, ana, beto, state };
    };
    const stopSharing = (room: FakeRoom, who: ReturnType<typeof addRemote>) => {
      who.remote.trackPublications.delete(who.video!.trackSid);
      room.emit(RoomEvent.TrackUnpublished, who.video!, who.remote);
    };

    it("al abrirla se ven todas, la propia incluida, sin audio y sin resuscribir las que ya se veían", async () => {
      const { controller, ana, beto, state } = await twoStreams();
      await controller.toggleScreenShare();
      expect(ana.video!.setSubscribed).not.toHaveBeenCalled();
      controller.watch("ana");
      controller.listen(null);
      showStage(controller);
      expect(state()).toMatchObject({ stageOpen: true, watching: ["ana", "yo", "beto"], listening: null });
      expect([ana.video!.isDesired, beto.video!.isDesired, ana.audio!.isDesired, beto.audio!.isDesired]).toEqual([true, true, false, false]);
      expect(ana.video!.setSubscribed).toHaveBeenCalledTimes(1);

      const watching = state().watching;
      controller.openStage();
      expect(state().watching).toBe(watching);
    });

    it("la que ya se escuchaba sigue sonando al abrirla", async () => {
      const { controller, ana, state } = await twoStreams();
      controller.watch("ana");
      showStage(controller);
      expect(state().listening).toBe("ana");
      expect(ana.audio!.setSubscribed).toHaveBeenCalledExactlyOnceWith(true);
    });

    it("una que empieza después aparece sola y sin audio", async () => {
      const { controller, room, state } = await twoStreams();
      showStage(controller);
      const carla = addRemote(room, "carla", { screen: true, screenAudio: true });
      expect(state().watching).toEqual(["ana", "beto", "carla"]);
      expect([carla.video!.isDesired, carla.audio!.isDesired]).toEqual([true, false]);
    });

    it("lo cerrado a mano no se reabre, salvo que vuelva a empezar o se pida", async () => {
      const { controller, room, ana, state } = await twoStreams();
      showStage(controller);
      controller.unwatch("ana");
      const carla = addRemote(room, "carla", { screen: true });
      expect(state().watching).toEqual(["beto", "carla"]);
      expect(ana.video!.isDesired).toBe(false);

      stopSharing(room, ana);
      // Volver a compartir publica una pista nueva.
      ana.video!.trackSid = "ana-otra-vez";
      ana.remote.trackPublications.set(ana.video!.trackSid, ana.video!);
      room.emit(RoomEvent.TrackPublished, ana.video!, ana.remote);
      expect(state().watching).toEqual(["beto", "carla", "ana"]);

      controller.unwatch("ana");
      controller.watch("ana");
      stopSharing(room, carla);
      expect(state().watching).toEqual(["beto", "ana"]);
    });

    it("tras «Dejar de ver todas» no reaparecen las que había, una nueva sí y «Ver todas» las recupera", async () => {
      const { controller, room, state } = await twoStreams();
      showStage(controller);
      controller.unwatchAll();
      expect(state().watching).toEqual([]);
      addRemote(room, "carla", { screen: true });
      expect(state().watching).toEqual(["carla"]);
      controller.watchAll();
      expect(state().watching).toEqual(["carla", "ana", "beto"]);
    });

    it("al volver al chat solo queda la que se escucha; cerrada no se abre nada y al reabrir se ven todas", async () => {
      const { controller, room, ana, beto, state } = await twoStreams();
      showStage(controller);
      controller.listen("beto");
      controller.unwatch("ana");
      controller.closeStage();
      expect(state()).toMatchObject({ stageOpen: false, watching: ["beto"], listening: "beto" });
      expect([beto.video!.isDesired, beto.audio!.isDesired, ana.video!.isDesired]).toEqual([true, true, false]);
      const carla = addRemote(room, "carla", { screen: true });
      expect(carla.video!.setSubscribed).not.toHaveBeenCalled();

      showStage(controller);
      expect(state().watching).toEqual(["beto", "ana", "carla"]);
      controller.listen(null);
      controller.closeStage();
      expect(state().watching).toEqual([]);
      expect([ana.video!.isDesired, beto.video!.isDesired, carla.video!.isDesired, beto.audio!.isDesired]).toEqual([false, false, false, false]);
    });

    it("«Ver» antes de entrar abre la vista: se ven todas y suena solo la pedida, aunque llegue la última", async () => {
      const { controller, rooms } = start();
      controller.attachStage();
      const joining = controller.join(A, "beto");
      expect(controller.getSnapshot()?.stageOpen).toBe(true);
      await vi.waitFor(() => expect(rooms).toHaveLength(1));
      const room = rooms[0]!;
      const ana = addRemote(room, "ana", { screen: true, screenAudio: true });
      await joining;
      const beto = addRemote(room, "beto", { screen: true, screenAudio: true });
      expect(controller.getSnapshot()).toMatchObject({ watching: ["ana", "beto"], listening: "beto" });
      expect([ana.audio!.isDesired, beto.audio!.isDesired]).toEqual([false, true]);
    });

    it("volver al chat cancela el «Ver» pendiente", async () => {
      const { controller, rooms } = start();
      const joining = controller.join(A, "ana");
      await vi.waitFor(() => expect(rooms).toHaveLength(1));
      await joining;
      controller.closeStage();
      const ana = addRemote(rooms[0]!, "ana", { screen: true });
      expect(ana.video!.setSubscribed).not.toHaveBeenCalled();
    });

    it("al entrar a otro canal con la vista abierta se ven las de ese canal; al salir se limpia", async () => {
      const { controller, rooms, state } = await twoStreams();
      showStage(controller);
      controller.unwatch("ana");
      await controller.join(B);
      expect(state()).toMatchObject({ stageOpen: true, watching: [] });
      addRemote(rooms[1]!, "ana", { screen: true });
      expect(state().watching).toEqual(["ana"]);

      await controller.leave();
      await controller.join(A);
      expect(state()).toMatchObject({ stageOpen: false, watching: [] });
    });

    it("una caída cierra la vista", async () => {
      const { controller, room, state } = await twoStreams();
      showStage(controller);
      room.emit(RoomEvent.Disconnected, DisconnectReason.PARTICIPANT_REMOVED);
      expect(state()).toMatchObject({ stageOpen: false, watching: [] });
      showStage(controller);
      expect(state().stageOpen).toBe(false);
    });
  });

  describe("vista elegida pero fuera de pantalla", () => {
    const setupStage = async () => {
      const s = await connected();
      const ana = addRemote(s.room, "ana", { screen: true, screenAudio: true });
      const beto = addRemote(s.room, "beto", { screen: true, screenAudio: true });
      const release = showStage(s.controller);
      const state = () => s.controller.getSnapshot()!;
      return { ...s, ana, beto, release, state };
    };

    it("se sueltan los vídeos no escuchados, lo nuevo no se suscribe y al volver se ven todas", async () => {
      const { controller, room, ana, beto, release, state } = await setupStage();
      controller.listen("beto");
      controller.unwatch("ana");
      release();
      await Promise.resolve();
      expect(state()).toMatchObject({ stageOpen: true, watching: ["beto"], listening: "beto" });
      const carla = addRemote(room, "carla", { screen: true });
      expect(carla.video!.setSubscribed).not.toHaveBeenCalled();
      expect(ana.video!.isDesired).toBe(false);
      expect([beto.video!.isDesired, beto.audio!.isDesired]).toEqual([true, true]);

      controller.attachStage();
      expect(state().watching).toEqual(["beto", "ana", "carla"]);
      expect(carla.video!.isDesired).toBe(true);
    });

    it("desmontar y volver a montar al momento (StrictMode) no suelta nada", async () => {
      const { controller, ana, beto, release, state } = await setupStage();
      controller.listen("ana");
      const calls = () => [ana.video!, ana.audio!, beto.video!].map((p) => p.setSubscribed.mock.calls.length);
      const before = calls();
      const watching = state().watching;
      release();
      controller.attachStage();
      await Promise.resolve();
      expect(state().watching).toBe(watching);
      expect(state().listening).toBe("ana");
      expect(calls()).toEqual(before);
    });

    it("elegida sin estar montada no suscribe nada solo", async () => {
      const { controller, room } = await connected();
      const ana = addRemote(room, "ana", { screen: true });
      controller.openStage();
      expect(ana.video!.setSubscribed).not.toHaveBeenCalled();
    });
  });

  describe.each([["sin StrictMode", Fragment], ["con StrictMode", StrictMode]])("montaje de StreamStage %s", (_name, Wrapper) => {
    afterEach(cleanup);
    const mount = () => render(createElement(Wrapper, null, createElement(StreamStage)));

    it("montarla muestra todas; desmontarla suelta los vídeos y deja el audio elegido", async () => {
      const { controller, room } = await connected();
      stage.controller = controller;
      const ana = addRemote(room, "ana", { screen: true, screenAudio: true });
      const beto = addRemote(room, "beto", { screen: true, screenAudio: true });
      controller.watch("beto");
      controller.openStage();
      const view = mount();
      await act(async () => undefined);
      expect(controller.getSnapshot()).toMatchObject({ watching: ["beto", "ana"], listening: "beto" });
      for (const pub of [ana.video!, beto.video!, beto.audio!]) expect(pub.setSubscribed).toHaveBeenCalledExactlyOnceWith(true);

      await act(async () => view.unmount());
      expect(controller.getSnapshot()).toMatchObject({ stageOpen: true, watching: ["beto"], listening: "beto" });
      expect(ana.video!.isDesired).toBe(false);
    });

    it("«Ver» desde fuera: la vista se monta después y el pedido sigue pendiente hasta que aparece", async () => {
      const { controller, rooms } = start();
      stage.controller = controller;
      const joining = controller.join(A, "ana");
      mount();
      await vi.waitFor(() => expect(rooms).toHaveLength(1));
      await act(() => joining);
      let ana!: ReturnType<typeof addRemote>;
      act(() => {
        ana = addRemote(rooms[0]!, "ana", { screen: true, screenAudio: true });
      });
      expect(controller.getSnapshot()).toMatchObject({ watching: ["ana"], listening: "ana" });
      expect(ana.audio!.setSubscribed).toHaveBeenCalledExactlyOnceWith(true);
    });
  });

  describe("reconexión completa de LiveKit", () => {
    /** Orden del SDK: retira a los remotos (despublicando sus pistas) con el estado aún «connected» y solo después avisa. */
    const restart = async (room: FakeRoom, remotes: ReturnType<typeof addRemote>[]) => {
      for (const { remote } of remotes) {
        room.remoteParticipants.delete(remote.identity);
        const publications = [...remote.trackPublications.values()];
        remote.trackPublications.clear();
        for (const pub of publications) room.emit(RoomEvent.TrackUnpublished, pub, remote);
        room.emit(RoomEvent.ParticipantDisconnected, remote);
      }
      room.emit(RoomEvent.Reconnecting);
      // Mientras tanto se republica lo propio: la misma pista local.
      if (room.screen.video) room.emit(RoomEvent.LocalTrackPublished, room.screen.video);
      await Promise.resolve();
      room.emit(RoomEvent.Reconnected);
      return remotes.map(({ remote }) => addRemote(room, remote.identity, { screen: true, screenAudio: true }));
    };
    const three = async () => {
      const s = await connected();
      const remotes = ["ana", "beto", "carla"].map((id) => addRemote(s.room, id, { screen: true, screenAudio: true }));
      showStage(s.controller);
      return { ...s, remotes, watching: () => s.controller.getSnapshot()!.watching };
    };

    it("lo cerrado a mano sigue cerrado, también la vista previa propia", async () => {
      const { controller, room, remotes, watching } = await three();
      await controller.toggleScreenShare();
      controller.unwatch("ana");
      controller.unwatch("yo");
      const after = await restart(room, remotes);
      expect([...watching()].sort()).toEqual(["beto", "carla"]);
      expect(after[0]!.video!.setSubscribed).not.toHaveBeenCalled();
    });

    it("tras «Dejar de ver todas» no vuelve ninguna", async () => {
      const { controller, room, remotes, watching } = await three();
      controller.unwatchAll();
      await restart(room, remotes);
      expect(watching()).toEqual([]);
    });
  });

  describe("limpieza de la captura y las suscripciones", () => {
    it("salir de la sala detiene la captura y suelta lo que se miraba", async () => {
      const { controller, room } = await connected();
      const ana = addRemote(room, "ana", { screen: true });
      controller.watch("ana");
      await controller.toggleScreenShare();
      const captured = [room.screen.video!, room.screen.audio!].map((p) => p.track!.mediaStreamTrack!);

      controller.leave();
      expect(captured.map((t) => t.readyState)).toEqual(["ended", "ended"]);
      expect(controller.getSnapshot()).toBeNull();
      expect(room.disconnect).toHaveBeenCalled();
      expect(ana.video!.setSubscribed).toHaveBeenCalledTimes(1); // solo la suscripción inicial al mirar
    });

    it("cambiar de canal detiene la captura de la sala anterior y la nueva empieza sin transmisiones", async () => {
      const { controller, rooms, room } = await connected();
      await controller.toggleScreenShare();
      const captured = room.screen.video!.track!.mediaStreamTrack!;

      await controller.join(B);
      expect(captured.readyState).toBe("ended");
      expect(controller.getSnapshot()).toMatchObject({ channelId: "cb", screenSharing: false, streams: [], watching: [] });
      expect(rooms[1]!.screen.video).toBeUndefined();
    });

    it("una caída o expulsión detiene la captura y limpia las transmisiones", async () => {
      const { controller, room } = await connected();
      await controller.toggleScreenShare();
      const captured = room.screen.video!.track!.mediaStreamTrack!;

      room.emit(RoomEvent.Disconnected, DisconnectReason.PARTICIPANT_REMOVED);
      await vi.waitFor(() => expect(controller.getSnapshot()?.status).toBe("disconnected"));
      expect(captured.readyState).toBe("ended");
      expect(controller.getSnapshot()).toMatchObject({ screenSharing: false, streams: [], watching: [] });
    });

    it("terminar la sesión desde fuera (canal borrado o expulsión) detiene la captura", async () => {
      const { controller, room } = await connected();
      await controller.toggleScreenShare();
      const captured = room.screen.video!.track!.mediaStreamTrack!;

      controller.terminate("El canal de voz se ha borrado.");
      await vi.waitFor(() => expect(captured.readyState).toBe("ended"));
      expect(controller.getSnapshot()).toMatchObject({ status: "disconnected", screenSharing: false, streams: [] });
    });

    it("si se sale mientras el diálogo del navegador está abierto, la captura que llega tarde se detiene", async () => {
      const gate = deferred();
      const { controller, room } = await connected();
      const original = room.localParticipant.setScreenShareEnabled;
      room.localParticipant.setScreenShareEnabled = async (...args: [boolean, unknown?, unknown?]) => {
        if (args[0]) await gate.promise;
        return original(...args);
      };
      const sharing = controller.toggleScreenShare();
      await vi.waitFor(() => expect(controller.getSnapshot()?.screenPending).toBe(true));

      controller.leave();
      gate.resolve();
      await sharing;
      expect(room.screen.video).toBeUndefined();
    });

    it("no se puede compartir si la sala no está conectada", async () => {
      const gate = deferred();
      const { controller, rooms } = start((r) => {
        r.connectGate = gate;
      });
      const joining = controller.join(A);
      await vi.waitFor(() => expect(rooms).toHaveLength(1));
      await controller.toggleScreenShare();
      expect(rooms[0]!.screenCalls).toEqual([]);
      gate.resolve();
      await joining;
    });
  });
});

describe("VoiceController: moderación", () => {
  const MIC = 2;
  const SCREEN = 3;
  const SCREEN_AUDIO = 4;
  const connected = async (configure?: (room: FakeRoom) => void) => {
    const s = start((room) => configure?.(room));
    await s.controller.join(A);
    return { ...s, room: s.rooms[0]! };
  };
  const setPermissions = (room: FakeRoom, sources: number[]) => {
    const previous = room.localParticipant.permissions;
    room.localParticipant.permissions = { canPublish: true, canPublishSources: sources };
    room.emit(RoomEvent.ParticipantPermissionsChanged, previous, room.localParticipant);
  };

  it("un silencio de servidor en vivo deja el micro bloqueado, silenciado y sin intentar publicar", async () => {
    const { controller, room, api } = await connected();
    expect(room.micEnabled).toBe(true);

    setPermissions(room, [SCREEN, SCREEN_AUDIO]);
    await vi.waitFor(() => expect(room.micEnabled).toBe(false));
    expect(controller.getSnapshot()).toMatchObject({ micBlocked: true, muted: true, notice: expect.stringMatching(/moderador te ha silenciado/) });
    await vi.waitFor(() => expect(api.setMine).toHaveBeenLastCalledWith("s1", true, false));

    // Pulsar silenciar no intenta abrir el micrófono.
    room.micCalls.length = 0;
    controller.toggleMute();
    await vi.waitFor(() => expect(controller.getSnapshot()?.micBlocked).toBe(true));
    await Promise.resolve();
    expect(room.micCalls).toEqual([]);
    expect(room.micEnabled).toBe(false);
  });

  it("al quitar el silencio de servidor el micro se puede volver a activar sin reconectar", async () => {
    const { controller, room } = await connected();
    setPermissions(room, [SCREEN, SCREEN_AUDIO]);
    await vi.waitFor(() => expect(controller.getSnapshot()?.micBlocked).toBe(true));

    setPermissions(room, [MIC, SCREEN, SCREEN_AUDIO]);
    expect(controller.getSnapshot()).toMatchObject({ micBlocked: false, muted: true, notice: null });
    expect(room.micEnabled).toBe(false);
    controller.toggleMute();
    await vi.waitFor(() => expect(room.micEnabled).toBe(true));
    expect(controller.getSnapshot()).toMatchObject({ muted: false, micBlocked: false });
    expect(room.connects).toBe(1);
  });

  it("un token sin permiso de micrófono entra silenciado y no abre el micrófono", async () => {
    const { controller, room } = await connected((r) => {
      r.localParticipant.permissions = { canPublish: true, canPublishSources: [SCREEN, SCREEN_AUDIO] };
    });
    expect(controller.getSnapshot()).toMatchObject({ status: "connected", micBlocked: true, muted: true, listenOnly: false });
    expect(room.micCalls).not.toContain(true);
    expect(room.micEnabled).toBe(false);
  });

  it("los permisos ajenos o sin cambios relevantes no tocan nada", async () => {
    const { controller, room } = await connected();
    room.emit(RoomEvent.ParticipantPermissionsChanged, undefined, { identity: "otro" });
    room.localParticipant.permissions = { canPublish: true, canPublishSources: [MIC, SCREEN, SCREEN_AUDIO] };
    room.emit(RoomEvent.ParticipantPermissionsChanged, undefined, room.localParticipant);
    expect(controller.getSnapshot()).toMatchObject({ micBlocked: false, screenAllowed: true, muted: false });
  });

  it("si el servidor despublica la pantalla y quita el permiso, queda «no compartiendo», con aviso y sin poder compartir", async () => {
    const { controller, room } = await connected();
    await controller.toggleScreenShare();
    expect(controller.getSnapshot()?.screenSharing).toBe(true);
    const tracks = [room.screen.video!.track!.mediaStreamTrack!, room.screen.audio!.track!.mediaStreamTrack!];

    // LiveKit quita el permiso y despublica las pistas: la captura local se detiene y la interfaz lo refleja.
    setPermissions(room, [MIC]);
    await vi.waitFor(() => expect(controller.getSnapshot()?.screenSharing).toBe(false));
    expect(controller.getSnapshot()).toMatchObject({
      status: "connected", error: null, streams: [], screenAllowed: false, screenNotice: "Un moderador ha detenido tu pantalla compartida.",
    });
    expect(tracks.map((t) => t.readyState)).toEqual(["ended", "ended"]);

    room.screenCalls.length = 0;
    await controller.toggleScreenShare();
    expect(room.screenCalls).toEqual([]);
    expect(controller.getSnapshot()?.screenSharing).toBe(false);
  });

  it("si la pista se despublica antes que el permiso, el aviso sale igualmente", async () => {
    const { controller, room } = await connected();
    await controller.toggleScreenShare();
    endFromBrowser(room);
    await vi.waitFor(() => expect(controller.getSnapshot()?.screenSharing).toBe(false));
    expect(controller.getSnapshot()?.screenNotice).toBeNull();

    setPermissions(room, [MIC]);
    expect(controller.getSnapshot()).toMatchObject({ screenAllowed: false, screenNotice: expect.stringMatching(/moderador ha detenido/) });
  });

  it("dejar de compartir uno mismo no genera el aviso del moderador", async () => {
    const { controller } = await connected();
    await controller.toggleScreenShare();
    await controller.toggleScreenShare();
    expect(controller.getSnapshot()).toMatchObject({ screenSharing: false, screenAllowed: true, screenNotice: null });
  });

  it("si la pista se despublica con el permiso ya quitado, el aviso sale sin esperar al evento de permisos", async () => {
    const { controller, room } = await connected();
    await controller.toggleScreenShare();
    room.localParticipant.permissions = { canPublish: true, canPublishSources: [MIC] };
    endFromBrowser(room);
    await vi.waitFor(() => expect(controller.getSnapshot()?.screenSharing).toBe(false));
    expect(controller.getSnapshot()).toMatchObject({ screenAllowed: false, screenNotice: expect.stringMatching(/moderador ha detenido/), error: null });
  });

  it("una desconexión por un moderador informa y deja volver a entrar", async () => {
    const { controller, room } = await connected();
    room.emit(RoomEvent.Disconnected, DisconnectReason.PARTICIPANT_REMOVED);
    expect(controller.getSnapshot()).toMatchObject({ status: "disconnected", canRetry: true, error: expect.stringMatching(/moderador te ha desconectado/) });
  });
});

describe("VoiceController: push-to-talk", () => {
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const ptt = async (configure?: (room: FakeRoom) => void) => {
    const s = start((room) => configure?.(room));
    s.controller.setPushToTalk(true);
    await s.controller.join(A);
    await flush();
    return { ...s, room: s.rooms[0]! };
  };

  it("entra con el micrófono cerrado: no se abre hasta pulsar el atajo", async () => {
    const { controller, room } = await ptt();
    expect(room.micCalls).toEqual([]);
    expect(room.micEnabled).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({ pushToTalk: true, transmitting: false, muted: false });
  });

  it("transmite mientras se mantiene el atajo y se silencia al soltarlo, sin avisar a la API del silencio", async () => {
    const { controller, room, api } = await ptt();
    controller.pushToTalk(true);
    await vi.waitFor(() => expect(controller.getSnapshot()?.transmitting).toBe(true));
    expect(room.micEnabled).toBe(true);
    controller.pushToTalk(false);
    await vi.waitFor(() => expect(controller.getSnapshot()?.transmitting).toBe(false));
    expect(room.micEnabled).toBe(false);
    expect(api.setMine).not.toHaveBeenCalled();
  });

  it("no transmite si estás silenciado o ensordecido", async () => {
    const { controller, room } = await ptt();
    controller.toggleMute();
    await vi.waitFor(() => expect(controller.getSnapshot()?.muted).toBe(true));
    controller.pushToTalk(true);
    await flush();
    expect(room.micEnabled).toBe(false);
    expect(controller.getSnapshot()?.transmitting).toBe(false);
    controller.pushToTalk(false);
    controller.toggleMute();
    await vi.waitFor(() => expect(controller.getSnapshot()?.muted).toBe(false));
    controller.toggleDeafen();
    await vi.waitFor(() => expect(controller.getSnapshot()?.deafened).toBe(true));
    controller.pushToTalk(true);
    await flush();
    expect(room.micEnabled).toBe(false);
  });

  it("no publica si un moderador te ha silenciado en el servidor", async () => {
    const { controller, room } = await ptt();
    const previous = room.localParticipant.permissions;
    room.localParticipant.permissions = { canPublish: true, canPublishSources: [3, 4] };
    room.emit(RoomEvent.ParticipantPermissionsChanged, previous, room.localParticipant);
    await vi.waitFor(() => expect(controller.getSnapshot()?.micBlocked).toBe(true));
    room.micCalls.length = 0;
    controller.pushToTalk(true);
    await flush();
    expect(room.micCalls).not.toContain(true);
    expect(room.micEnabled).toBe(false);
  });

  it("al perder la conexión con el atajo pulsado se silencia, y no vuelve a transmitir sin una pulsación nueva", async () => {
    const { controller, room } = await ptt();
    controller.pushToTalk(true);
    await vi.waitFor(() => expect(room.micEnabled).toBe(true));
    room.emit(RoomEvent.Reconnecting);
    await vi.waitFor(() => expect(room.micEnabled).toBe(false));
    expect(controller.getSnapshot()?.transmitting).toBe(false);
    room.emit(RoomEvent.Reconnected);
    await flush();
    expect(room.micEnabled).toBe(false);
    controller.pushToTalk(true);
    await vi.waitFor(() => expect(room.micEnabled).toBe(true));
  });

  it("una desconexión definitiva deja transmitting a false", async () => {
    const { controller, room } = await ptt();
    controller.pushToTalk(true);
    await vi.waitFor(() => expect(controller.getSnapshot()?.transmitting).toBe(true));
    room.emit(RoomEvent.Disconnected, DisconnectReason.SERVER_SHUTDOWN);
    await vi.waitFor(() => expect(controller.getSnapshot()?.status).toBe("disconnected"));
    expect(controller.getSnapshot()?.transmitting).toBe(false);
  });

  it("activarlo en plena llamada cierra el micrófono; desactivarlo lo devuelve a su estado normal", async () => {
    const { controller, rooms } = start();
    await controller.join(A);
    const live_ = rooms[0]!;
    expect(live_.micEnabled).toBe(true);
    controller.setPushToTalk(true);
    await vi.waitFor(() => expect(live_.micEnabled).toBe(false));
    controller.setPushToTalk(false);
    await vi.waitFor(() => expect(live_.micEnabled).toBe(true));
    expect(controller.getSnapshot()).toMatchObject({ pushToTalk: false, transmitting: false });
  });

  it("sin micrófono, al pulsar el atajo queda solo escuchando y avisado", async () => {
    const denied = Object.assign(new Error("x"), { name: "NotAllowedError" });
    const { controller, room, api } = await ptt((r) => {
      r.micEnableError = denied;
    });
    controller.pushToTalk(true);
    await vi.waitFor(() => expect(controller.getSnapshot()?.listenOnly).toBe(true));
    expect(room.micEnabled).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({ muted: true, transmitting: false });
    await vi.waitFor(() => expect(api.setMine).toHaveBeenCalledWith("s1", true, false));
  });

  it("si no se puede silenciar al soltar, no se anuncia un silencio falso", async () => {
    const { controller, room } = await ptt();
    controller.pushToTalk(true);
    await vi.waitFor(() => expect(room.micEnabled).toBe(true));
    room.micDisableFails = true;
    controller.pushToTalk(false);
    await vi.waitFor(() => expect(controller.getSnapshot()?.notice).toMatch(/sigue activo/));
    expect(controller.getSnapshot()?.transmitting).toBe(true);
  });

  it("sin modo push-to-talk el atajo no hace nada", async () => {
    const { controller, rooms } = start();
    await controller.join(A);
    const room = rooms[0]!;
    room.micCalls.length = 0;
    controller.pushToTalk(true);
    await flush();
    expect(room.micCalls).toEqual([]);
    expect(room.micEnabled).toBe(true);
  });

  it("leave devuelve una promesa que se resuelve al cerrar la sala", async () => {
    const { controller, room } = await ptt();
    await controller.leave();
    expect(room.disconnect).toHaveBeenCalled();
  });
});

describe("VoiceController: micrófono mientras se abre al entrar", () => {
  /** Entra con la apertura del micrófono a medias. */
  const opening = async () => {
    const gate = deferred();
    const s = start((room, i) => {
      if (i === 0) room.micOpenGate = gate;
    });
    const joining = s.controller.join(A);
    await vi.waitFor(() => expect(s.rooms[0]?.micPublishing).toBe(true));
    const room = s.rooms[0]!;
    const state = () => s.controller.getSnapshot()!;
    const finish = async () => {
      gate.resolve();
      await joining;
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { ...s, room, state, finish };
  };

  it("«Silenciar» durante la apertura acaba silenciando de verdad, y no lo muestra antes", async () => {
    const { controller, api, room, state, finish } = await opening();
    controller.toggleMute();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state().muted).toBe(false);
    expect(room.micCalls).toEqual([true]);
    await finish();
    expect(state().muted).toBe(true);
    expect(room.micEnabled).toBe(false);
    expect(api.setMine).toHaveBeenLastCalledWith("s1", true, false);
  });

  it("dos pulsaciones durante la apertura dejan el micrófono abierto", async () => {
    const { controller, room, state, finish } = await opening();
    controller.toggleMute();
    controller.toggleMute();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Nada se pide al SDK mientras la apertura está en curso.
    expect(room.micCalls).toEqual([true]);
    await finish();
    expect(room.micCalls).toEqual([true, false, true]);
    expect(state().muted).toBe(false);
    expect(room.micEnabled).toBe(true);
  });

  it("ensordecer durante la apertura corta el audio remoto ya y después el micrófono", async () => {
    const { controller, room, state, finish } = await opening();
    const audio = subscribe(room, "otro-audio") as HTMLAudioElement;
    controller.toggleDeafen();
    expect(audio.muted).toBe(true);
    await finish();
    expect(state().deafened).toBe(true);
    expect(room.micEnabled).toBe(false);
    expect(audio.muted).toBe(true);
  });

  it("salir con la apertura colgada no retiene la cola de la sala nueva, y la captura vieja no queda viva", async () => {
    const { controller, rooms, room, state, finish } = await opening();
    await controller.join(B);
    controller.toggleMute();
    await vi.waitFor(() => expect(state().muted).toBe(true));
    expect(rooms[1]!.micEnabled).toBe(false);
    await finish();
    expect(room.micTrack?.readyState).toBe("ended");
    expect(room.micCalls).toEqual([true]);
    expect(rooms[1]!.micCalls).toEqual([true, false]);
  });

  it("si al silenciar la pista sigue emitiendo sin dar error, no se muestra ni se anuncia silenciado", async () => {
    const { controller, api, rooms } = start();
    await controller.join(A);
    rooms[0]!.micDisableSilent = true;
    controller.toggleMute();
    await vi.waitFor(() => expect(controller.getSnapshot()?.notice).toMatch(/sigue activo/));
    expect(controller.getSnapshot()).toMatchObject({ muted: false, deafened: false });
    expect(rooms[0]!.micEnabled).toBe(true);
    expect(rooms[0]!.micCalls).toEqual([true, false, false]);
    expect(api.setMine).not.toHaveBeenCalledWith("s1", true, expect.anything());
  });

  it("si la apertura falla, lo pulsado mientras tanto no vuelve a intentar abrirlo", async () => {
    const { controller, room, state, finish } = await opening();
    controller.toggleMute();
    controller.toggleMute();
    room.micEnableError = Object.assign(new Error("denegado"), { name: "NotAllowedError" });
    await finish();
    expect(state()).toMatchObject({ muted: true, listenOnly: true });
    expect(room.micCalls).toEqual([true]);
  });

  describe("la intención pulsada se conserva al cambiar de sala", () => {
    it("ensordecer y cambiar de canal antes de aplicarse: se entra ensordecido y sin abrir el micrófono", async () => {
      const { controller, api, rooms, state } = await opening();
      controller.toggleDeafen();
      expect(state().deafened).toBe(false);
      await controller.join(B);
      expect(state()).toMatchObject({ channelId: "cb", deafened: true });
      expect(rooms[1]!.micCalls).toEqual([]);
      expect((subscribe(rooms[1]!, "en-b") as HTMLAudioElement).muted).toBe(true);
      await vi.waitFor(() => expect(api.setMine).toHaveBeenLastCalledWith("s1", true, true));
    });

    it("silenciar y cambiar de canal: se entra silenciado y sin abrir el micrófono", async () => {
      const { controller, rooms, state } = await opening();
      controller.toggleMute();
      await controller.join(B);
      expect(state()).toMatchObject({ muted: true, deafened: false });
      expect(rooms[1]!.micCalls).toEqual([]);
    });

    it.each([
      ["dos veces silenciar", (c: VoiceController) => { c.toggleMute(); c.toggleMute(); }],
      ["dos veces ensordecer", (c: VoiceController) => { c.toggleDeafen(); c.toggleDeafen(); }],
      ["ensordecer y silenciar", (c: VoiceController) => { c.toggleDeafen(); c.toggleMute(); }],
    ])("%s se anula", async (_name, press) => {
      const { controller, rooms, state } = await opening();
      press(controller);
      await controller.join(B);
      expect(state()).toMatchObject({ muted: false, deafened: false });
      expect(rooms[1]!.micCalls).toEqual([true]);
    });

    it("«Volver a entrar» tras una caída también la conserva", async () => {
      const { controller, rooms, room, state } = await opening();
      controller.toggleDeafen();
      room.emit(RoomEvent.Disconnected, DisconnectReason.SERVER_SHUTDOWN);
      controller.retry();
      await vi.waitFor(() => expect(state().status).toBe("connected"));
      expect(state().deafened).toBe(true);
      expect(rooms[1]!.micCalls).toEqual([]);
    });

    it("salir del todo la olvida", async () => {
      const { controller, rooms, state } = await opening();
      controller.toggleDeafen();
      await controller.leave();
      await controller.join(B);
      expect(state()).toMatchObject({ muted: false, deafened: false });
      expect(rooms[1]!.micCalls).toEqual([true]);
    });

    it("lo encolado en la sala vieja no se aplica a la nueva cuando su apertura termina después", async () => {
      const { controller, api, rooms, state, finish } = await opening();
      controller.toggleMute();
      await controller.join(B);
      await finish();
      expect(state()).toMatchObject({ channelId: "cb", muted: true });
      expect(rooms[1]!.micCalls).toEqual([]);
      expect(api.setMine).toHaveBeenLastCalledWith("s1", true, false);
    });

    it("una vez heredada no vuelve a mandar en el siguiente cambio de canal", async () => {
      const { controller, rooms, state } = await opening();
      // Dos pulsaciones: la intención heredada es «sin silenciar».
      controller.toggleMute();
      controller.toggleMute();
      await controller.join(B);
      // Después se queda silenciado sin pulsar nada (silencio del servidor).
      rooms[1]!.localParticipant.permissions = { canPublish: false };
      rooms[1]!.emit(RoomEvent.ParticipantPermissionsChanged, undefined, rooms[1]!.localParticipant);
      await vi.waitFor(() => expect(state().muted).toBe(true));
      await controller.join(A);
      expect(state().muted).toBe(true);
      expect(rooms[2]!.micCalls).toEqual([]);
    });

    it("una pulsación que termina de aplicarse no borra la intención de la siguiente", async () => {
      const { controller, rooms } = start();
      await controller.join(A);
      const room = rooms[0]!;
      const first = deferred();
      room.micGate = first;
      controller.toggleMute();
      await vi.waitFor(() => expect(room.micCalls).toEqual([true, false]));
      controller.toggleMute();
      // La segunda (volver a hablar) se queda a medias.
      room.micOpenGate = deferred();
      first.resolve();
      await vi.waitFor(() => expect(room.micCalls).toEqual([true, false, true]));
      expect(controller.getSnapshot()?.muted).toBe(true);
      await controller.join(B);
      expect(controller.getSnapshot()).toMatchObject({ muted: false });
      expect(rooms[1]!.micCalls).toEqual([true]);
    });

    it("si silenciar falla y se deshace, la intención también", async () => {
      const { controller, rooms } = start();
      await controller.join(A);
      rooms[0]!.micDisableFails = true;
      controller.toggleMute();
      await vi.waitFor(() => expect(controller.getSnapshot()?.notice).toMatch(/sigue activo/));
      await controller.join(B);
      expect(controller.getSnapshot()).toMatchObject({ muted: false });
      expect(rooms[1]!.micCalls).toEqual([true]);
    });
  });
});

describe("permiso de micrófono antes de conectar", () => {
  const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  afterEach(() => {
    if (original) Object.defineProperty(navigator, "mediaDevices", original);
    else delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    localStorage.clear();
  });

  /** `getUserMedia` simulado: cada captura concedida queda en `tracks` para comprobar que se detiene. */
  function fakeMedia(behaviour: () => Promise<void> = async () => undefined) {
    const tracks: FakeMediaTrack[] = [];
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      void constraints;
      await behaviour();
      const track = new FakeMediaTrack();
      tracks.push(track);
      return { getTracks: () => [track] };
    });
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
    return { getUserMedia, tracks };
  }
  const fails = (name: string) => () => Promise.reject(Object.assign(new Error("x"), { name }));
  const states = (tracks: FakeMediaTrack[]) => tracks.map((track) => track.readyState);

  it("se pide antes del token y de conectar, sigue viva mientras conecta y se detiene al quedar dentro", async () => {
    const gate = deferred<void>();
    const { getUserMedia, tracks } = fakeMedia();
    const { controller, api, rooms } = start((r) => { r.connectGate = gate; });
    const joining = controller.join(A);
    await vi.waitFor(() => expect(rooms[0]?.connects).toBe(1));
    expect(getUserMedia.mock.invocationCallOrder[0]!).toBeLessThan(api.token.mock.invocationCallOrder[0]!);
    expect(states(tracks)).toEqual(["live"]);
    expect(rooms[0]!.micCalls).toEqual([]);
    gate.resolve();
    await joining;
    expect(states(tracks)).toEqual(["ended"]);
    expect(rooms[0]!.micCalls).toEqual([true]);
  });

  it("usa el micrófono elegido como preferencia, sin exigirlo", async () => {
    localStorage.setItem("somoscotorra.voice.input", "mic-ficticio");
    const { getUserMedia } = fakeMedia();
    const { controller } = start();
    await controller.join(A);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { ideal: "mic-ficticio" } } });
  });

  it.each(["NotAllowedError", "NotFoundError"])("con %s entra solo escuchando, con un único aviso y sin volver a pedirlo", async (name) => {
    const { getUserMedia } = fakeMedia(fails(name));
    const { controller, api, rooms } = start();
    await controller.join(A);
    expect(controller.getSnapshot()).toMatchObject({ status: "connected", listenOnly: true, muted: true, error: null });
    expect(controller.getSnapshot()?.notice).toBeTruthy();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(rooms[0]!.micCalls).toEqual([]);
    await vi.waitFor(() => expect(api.setMine).toHaveBeenCalledWith("s1", true, false));
  });

  it("otro fallo de captura no decide nada: el micrófono se intenta abrir como siempre", async () => {
    fakeMedia(fails("NotReadableError"));
    const { controller, rooms } = start();
    await controller.join(A);
    expect(rooms[0]!.micCalls).toEqual([true]);
    expect(controller.getSnapshot()).toMatchObject({ status: "connected", listenOnly: false, notice: null });
  });

  it.each([
    ["el token", "token"],
    ["la conexión", "connect"],
    ["el modo de cifrado", "mode"],
  ])("se detiene si falla %s", async (_name, step) => {
    const { tracks } = fakeMedia();
    const { controller, api } = start((r) => {
      if (step !== "connect") return;
      r.connectGate = deferred();
      r.connectGate.promise.catch(() => undefined);
      r.connectGate.reject(new Error("sin red"));
    });
    if (step === "token") api.token.mockRejectedValueOnce(new ApiError(500, "Error", "x"));
    if (step === "mode") api.token.mockResolvedValueOnce({ url: "ws://livekit.invalid", token: "prueba", room: "r", e2ee: true });
    await controller.join(A);
    expect(controller.getSnapshot()?.status).toBe("disconnected");
    expect(states(tracks)).toEqual(["ended"]);
  });

  it("colgar mientras conecta la detiene al momento", async () => {
    const gate = deferred<void>();
    const { tracks } = fakeMedia();
    const { controller, rooms } = start((r) => { r.connectGate = gate; });
    const joining = controller.join(A);
    await vi.waitFor(() => expect(rooms[0]?.connects).toBe(1));
    void controller.leave();
    expect(states(tracks)).toEqual(["ended"]);
    gate.resolve();
    await joining;
    expect(controller.getSnapshot()).toBeNull();
  });

  it("colgar con el aviso de permiso abierto: al concederlo después se detiene y no se conecta", async () => {
    const prompt = deferred<void>();
    const { getUserMedia, tracks } = fakeMedia(() => prompt.promise);
    const { controller, api, rooms } = start();
    const joining = controller.join(A);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    void controller.leave();
    prompt.resolve();
    await joining;
    expect(states(tracks)).toEqual(["ended"]);
    expect(api.token).not.toHaveBeenCalled();
    expect(rooms).toHaveLength(0);
    expect(controller.getSnapshot()).toBeNull();
  });

  it("cambiar de canal con el aviso abierto: solo entra la segunda petición y no queda ninguna captura", async () => {
    const prompt = deferred<void>();
    const { getUserMedia, tracks } = fakeMedia(() => prompt.promise);
    const { controller, rooms } = start();
    const first = controller.join(A);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    const second = controller.join(B);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    prompt.resolve();
    await Promise.all([first, second]);
    expect(states(tracks)).toEqual(["ended", "ended"]);
    expect(rooms).toHaveLength(1);
    expect(controller.getSnapshot()).toMatchObject({ channelId: "cb", status: "connected", listenOnly: false });
  });

  it("silenciado, silenciado por un moderador o con push-to-talk pide el permiso pero no publica audio", async () => {
    const { tracks } = fakeMedia();
    const muted = start();
    await muted.controller.join(A);
    muted.controller.toggleMute();
    await vi.waitFor(() => expect(muted.controller.getSnapshot()?.muted).toBe(true));
    await muted.controller.join(B);
    expect(muted.rooms[1]!.micCalls).toEqual([]);

    const moderated = start((r) => { r.localParticipant.permissions = { canPublish: false }; });
    await moderated.controller.join(A);
    expect(moderated.controller.getSnapshot()).toMatchObject({ micBlocked: true, listenOnly: false });
    expect(moderated.rooms[0]!.micCalls).not.toContain(true);

    const ptt = start();
    ptt.controller.setPushToTalk(true);
    await ptt.controller.join(A);
    expect(ptt.rooms[0]!.micCalls).not.toContain(true);

    expect(tracks).toHaveLength(4);
    expect(states(tracks).every((s) => s === "ended")).toBe(true);
  });
});

describe("VoiceController: silenciar o ensordecer mientras se conecta", () => {
  const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  afterEach(() => {
    if (original) Object.defineProperty(navigator, "mediaDevices", original);
    else delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  });

  type Stage = "permiso" | "token" | "connect";
  const stages: [string, Stage][] = [["con el permiso sin responder", "permiso"], ["esperando el token", "token"], ["durante connect", "connect"]];
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  /** Entra al canal y deja la entrada parada en el paso pedido hasta `finish` (o `fail`, solo en connect). */
  async function stalled(stage: Stage) {
    const gate = deferred();
    gate.promise.catch(() => undefined);
    let asked = 0;
    if (stage === "permiso") {
      const getUserMedia = async () => {
        asked++;
        await gate.promise;
        return { getTracks: () => [new FakeMediaTrack()] };
      };
      Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
    }
    const s = start((room, i) => {
      if (stage === "connect" && i === 0) room.connectGate = gate;
    });
    if (stage === "token") {
      s.api.token.mockImplementationOnce(async () => {
        await gate.promise;
        return { url: "ws://livekit.invalid", token: "prueba", room: "r", e2ee: false };
      });
    }
    const joining = s.controller.join(A);
    await vi.waitFor(() => {
      if (stage === "permiso") expect(asked).toBe(1);
      else if (stage === "token") expect(s.api.token).toHaveBeenCalledTimes(1);
      else expect(s.rooms[0]?.connects).toBe(1);
    });
    const state = () => s.controller.getSnapshot()!;
    const finish = async () => {
      gate.resolve();
      await joining;
      await tick();
    };
    const fail = async () => {
      gate.reject(new Error("sin red"));
      await joining;
    };
    return { ...s, joining, state, finish, fail };
  }

  describe.each(stages)("%s", (_name, stage) => {
    it("«Silenciar» se muestra ya y se entra sin abrir el micrófono, avisando solo una vez dentro", async () => {
      const { controller, api, rooms, state, finish } = await stalled(stage);
      controller.toggleMute();
      expect(state()).toMatchObject({ status: "connecting", muted: true, deafened: false });
      await tick();
      expect(api.setMine).not.toHaveBeenCalled();
      await finish();
      expect(state()).toMatchObject({ status: "connected", muted: true, deafened: false });
      expect(rooms[0]!.micCalls).toEqual([]);
      expect(api.setMine).toHaveBeenCalledExactlyOnceWith("s1", true, false);
    });

    it("«Ensordecer» entra ensordecido, sin micrófono y con el audio remoto silenciado", async () => {
      const { controller, api, rooms, state, finish } = await stalled(stage);
      controller.toggleDeafen();
      expect(state()).toMatchObject({ status: "connecting", deafened: true });
      await finish();
      expect(state()).toMatchObject({ status: "connected", muted: false, deafened: true });
      expect(rooms[0]!.micCalls).toEqual([]);
      expect((subscribe(rooms[0]!, "T1") as HTMLAudioElement).muted).toBe(true);
      expect(api.setMine).toHaveBeenCalledExactlyOnceWith("s1", true, true);
    });

    it.each([
      ["dos veces silenciar", (c: VoiceController) => { c.toggleMute(); c.toggleMute(); }],
      ["dos veces ensordecer", (c: VoiceController) => { c.toggleDeafen(); c.toggleDeafen(); }],
      ["ensordecer y silenciar", (c: VoiceController) => { c.toggleDeafen(); c.toggleMute(); }],
    ])("%s se anula: se entra con el micrófono abierto", async (_press, press) => {
      const { controller, api, rooms, state, finish } = await stalled(stage);
      press(controller);
      await finish();
      expect(state()).toMatchObject({ status: "connected", muted: false, deafened: false });
      expect(rooms[0]!.micCalls).toEqual([true]);
      expect(api.setMine).not.toHaveBeenCalled();
    });

    it("cambiar de canal durante la espera hereda lo último pulsado", async () => {
      const { controller, rooms, state, finish } = await stalled(stage);
      controller.toggleMute();
      const second = controller.join(B);
      // Con el permiso sin responder, la segunda entrada espera la misma respuesta.
      await Promise.all([second, finish()]);
      expect(state()).toMatchObject({ channelId: "cb", status: "connected", muted: true });
      expect(rooms.flatMap((r) => r.micCalls)).toEqual([]);
    });

    it("salir del todo lo olvida", async () => {
      const { controller, rooms, state, finish } = await stalled(stage);
      controller.toggleDeafen();
      expect(state().deafened).toBe(true);
      void controller.leave();
      await finish();
      expect(controller.getSnapshot()).toBeNull();
      await controller.join(B);
      expect(state()).toMatchObject({ muted: false, deafened: false });
      expect(rooms.at(-1)!.micCalls).toEqual([true]);
    });
  });

  it("el audio remoto que llega antes de estar dentro ya nace silenciado si se ensordeció", async () => {
    const { controller, rooms, finish } = await stalled("connect");
    const before = subscribe(rooms[0]!, "antes") as HTMLAudioElement;
    controller.toggleDeafen();
    expect(before.muted).toBe(true);
    expect((subscribe(rooms[0]!, "despues") as HTMLAudioElement).muted).toBe(true);
    await finish();
  });

  it("si falla la conexión, «Volver a entrar» conserva lo pulsado", async () => {
    const { controller, rooms, state, fail } = await stalled("connect");
    controller.toggleMute();
    await fail();
    expect(state()).toMatchObject({ status: "disconnected", muted: true });
    controller.retry();
    await vi.waitFor(() => expect(state().status).toBe("connected"));
    expect(state().muted).toBe(true);
    expect(rooms[1]!.micCalls).toEqual([]);
  });

  it("quitar durante la conexión el silencio heredado abre el micrófono al entrar", async () => {
    const gate = deferred();
    const { controller, api, rooms } = start((room, i) => {
      if (i === 1) room.connectGate = gate;
    });
    await controller.join(A);
    controller.toggleMute();
    await vi.waitFor(() => expect(controller.getSnapshot()?.muted).toBe(true));
    api.setMine.mockClear();
    const joining = controller.join(B);
    await vi.waitFor(() => expect(rooms[1]?.connects).toBe(1));
    controller.toggleMute();
    expect(controller.getSnapshot()?.muted).toBe(false);
    await tick();
    expect(rooms[1]!.micCalls).toEqual([]);
    gate.resolve();
    await joining;
    expect(rooms[1]!.micCalls).toEqual([true]);
    expect(api.setMine).not.toHaveBeenCalled();
  });
});

describe("VoiceController: aviso de silenciarse y volver a hablar", () => {
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const denied = () => Object.assign(new Error("denegado"), { name: "NotAllowedError" });
  /** Controlador con un suscriptor que anota cada aviso y el estado que había al recibirlo. */
  const listening = (configure?: (room: FakeRoom) => void) => {
    const s = start((room) => configure?.(room));
    const notices: { muted: boolean; micEnabled: boolean; shown: boolean | undefined }[] = [];
    s.controller.onMuteToggled((muted) =>
      notices.push({ muted, micEnabled: s.rooms.at(-1)!.micEnabled, shown: s.controller.getSnapshot()?.muted }));
    const sounds = () => notices.map((n) => n.muted);
    return { ...s, notices, sounds };
  };
  const joined = async (configure?: (room: FakeRoom) => void) => {
    const s = listening(configure);
    await s.controller.join(A);
    await flush();
    return { ...s, room: s.rooms[0]! };
  };
  const block = (room: FakeRoom) => {
    room.localParticipant.permissions = { canPublish: true, canPublishSources: [3, 4] };
    room.emit(RoomEvent.ParticipantPermissionsChanged, undefined, room.localParticipant);
  };

  it("entrar a la sala no avisa", async () => {
    const { sounds } = await joined();
    expect(sounds()).toEqual([]);
  });

  it("avisa de silenciar y de volver a hablar con el cambio ya aplicado, no al pulsar", async () => {
    const { controller, room, notices, sounds } = await joined();
    const gate = deferred();
    room.micGate = gate;
    controller.toggleMute();
    await flush();
    expect(sounds()).toEqual([]);
    gate.resolve();
    await flush();
    expect(notices).toEqual([{ muted: true, micEnabled: false, shown: true }]);
    controller.toggleMute();
    await flush();
    expect(notices[1]).toEqual({ muted: false, micEnabled: true, shown: false });
  });

  it("silenciar estando ensordecido avisa de que se vuelve a hablar, y Ensordecer no avisa", async () => {
    const { controller, sounds } = await joined();
    controller.toggleDeafen();
    await flush();
    expect(sounds()).toEqual([]);
    controller.toggleMute();
    await flush();
    expect(sounds()).toEqual([false]);
    controller.toggleDeafen();
    controller.toggleDeafen();
    await flush();
    expect(sounds()).toEqual([false]);
  });

  it("el atajo de push-to-talk y activar el modo no avisan; el botón sí", async () => {
    const { controller, sounds } = await joined();
    controller.setPushToTalk(true);
    controller.pushToTalk(true);
    controller.pushToTalk(false);
    await flush();
    expect(sounds()).toEqual([]);
    controller.toggleMute();
    await flush();
    expect(sounds()).toEqual([true]);
  });

  it("«Activar micrófono» estando solo escuchando avisa solo si se abre", async () => {
    const { controller, room, sounds } = await joined((r) => { r.micEnableError = denied(); });
    expect(controller.getSnapshot()?.listenOnly).toBe(true);
    controller.toggleMute();
    await flush();
    expect(sounds()).toEqual([]);
    room.micEnableError = null;
    controller.toggleMute();
    await flush();
    expect(sounds()).toEqual([false]);
  });

  it.each([
    ["sin error", (room: FakeRoom) => { room.micDisableSilent = true; }],
    ["con error", (room: FakeRoom) => { room.micDisableFails = true; }],
  ])("no avisa si la pista no se corta (%s)", async (_name, breakMic) => {
    const { controller, room, sounds } = await joined();
    breakMic(room);
    controller.toggleMute();
    await flush();
    expect(controller.getSnapshot()?.notice).toMatch(/sigue activo/);
    expect(sounds()).toEqual([]);
  });

  it("no avisa si en un canal cifrado no hay cifrado activo", async () => {
    const api = {
      token: vi.fn(async () => ({ url: "ws://livekit.invalid", token: "prueba", room: "r", e2ee: true })),
      setMine: vi.fn(async () => undefined),
    };
    const room = new FakeRoom();
    owners.set(room.localParticipant, room);
    const participant = Object.assign(room.localParticipant, { isE2EEEnabled: false });
    Object.assign(room, { setE2EEEnabled: async (on: boolean) => { participant.isE2EEEnabled = on; } });
    const controller = new VoiceController(api, () => room as unknown as Room, async () => ({ worker: { terminate: vi.fn() } }) as never, () => true);
    live.push(controller);
    const sounds: boolean[] = [];
    controller.onMuteToggled((muted) => sounds.push(muted));
    await controller.join({ ...A, e2ee: true }, undefined, "clave-de-prueba");
    controller.toggleMute();
    await flush();
    expect(sounds).toEqual([true]);
    participant.isE2EEEnabled = false;
    controller.toggleMute();
    await flush();
    expect(controller.getSnapshot()?.muted).toBe(true);
    expect(sounds).toEqual([true]);
  });

  it("no avisa si un moderador te tiene silenciado", async () => {
    const { controller, room, sounds } = await joined();
    block(room);
    await flush();
    controller.toggleMute();
    await flush();
    expect(sounds()).toEqual([]);
  });

  it("no avisa si un moderador silencia mientras se abre el micrófono", async () => {
    const { controller, room, sounds } = await joined();
    controller.toggleMute();
    await flush();
    const gate = deferred();
    room.micOpenGate = gate;
    controller.toggleMute();
    await vi.waitFor(() => expect(room.micPublishing).toBe(true));
    block(room);
    gate.resolve();
    await flush();
    expect(controller.getSnapshot()?.micBlocked).toBe(true);
    expect(sounds()).toEqual([true]);
  });

  it("no avisa si se sale de la sala antes de aplicarse", async () => {
    const { controller, room, sounds } = await joined();
    const gate = deferred();
    room.micGate = gate;
    controller.toggleMute();
    await flush();
    await controller.leave();
    gate.resolve();
    await flush();
    expect(sounds()).toEqual([]);
  });

  it("no avisa si se cambia de canal antes de aplicarse, aunque la sala nueva quede igual", async () => {
    const { controller, room, sounds } = await joined();
    const gate = deferred();
    room.micGate = gate;
    controller.toggleMute();
    await flush();
    await controller.join(B);
    gate.resolve();
    await flush();
    expect(controller.getSnapshot()).toMatchObject({ channelId: "cb", muted: true });
    expect(sounds()).toEqual([]);
  });

  it("pulsar durante «Conectando…» no avisa, ni al quedar dentro", async () => {
    const gate = deferred();
    const { controller, rooms, sounds } = listening((room) => { room.connectGate = gate; });
    const joining = controller.join(A);
    await vi.waitFor(() => expect(rooms[0]?.connects).toBe(1));
    controller.toggleMute();
    gate.resolve();
    await joining;
    await flush();
    expect(controller.getSnapshot()).toMatchObject({ status: "connected", muted: true });
    expect(sounds()).toEqual([]);
  });

  it("un suscriptor que falla no afecta al silenciado ni a los demás, y la baja deja de avisar", async () => {
    const { controller, room, api } = await joined();
    const off = controller.onMuteToggled(() => { throw new Error("sin audio"); });
    const other = vi.fn();
    const offOther = controller.onMuteToggled(other);
    controller.toggleMute();
    await flush();
    expect(room.micEnabled).toBe(false);
    expect(controller.getSnapshot()?.muted).toBe(true);
    expect(api.setMine).toHaveBeenLastCalledWith("s1", true, false);
    expect(other).toHaveBeenCalledTimes(1);
    off();
    offOther();
    controller.toggleMute();
    await flush();
    expect(other).toHaveBeenCalledTimes(1);
  });
});

describe("VoiceController: aviso de ensordecer y volver a oír", () => {
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const denied = () => Object.assign(new Error("denegado"), { name: "NotAllowedError" });
  /** Controlador con suscriptores que anotan cada aviso de ensordecer (y el estado que había) y de silencio. */
  const listening = (configure?: (room: FakeRoom) => void) => {
    const s = start((room) => configure?.(room));
    const notices: { deafened: boolean; micEnabled: boolean | undefined; shown: boolean | undefined }[] = [];
    const mutes: boolean[] = [];
    s.controller.onDeafenToggled((deafened) =>
      notices.push({ deafened, micEnabled: s.rooms.at(-1)?.micEnabled, shown: s.controller.getSnapshot()?.deafened }));
    s.controller.onMuteToggled((muted) => mutes.push(muted));
    const sounds = () => notices.map((n) => n.deafened);
    return { ...s, notices, sounds, mutes };
  };
  const joined = async (configure?: (room: FakeRoom) => void) => {
    const s = listening(configure);
    await s.controller.join(A);
    await flush();
    return { ...s, room: s.rooms[0]! };
  };
  const block = (room: FakeRoom) => {
    room.localParticipant.permissions = { canPublish: true, canPublishSources: [3, 4] };
    room.emit(RoomEvent.ParticipantPermissionsChanged, undefined, room.localParticipant);
  };
  const press = async (controller: VoiceController) => {
    controller.toggleDeafen();
    await flush();
  };

  it("avisa de ensordecer una vez y con el micrófono ya cortado, no al pulsar", async () => {
    const { controller, room, notices, mutes } = await joined();
    const gate = deferred();
    room.micGate = gate;
    await press(controller);
    expect(controller.getSnapshot()?.deafened).toBe(true);
    expect(notices).toEqual([]);
    gate.resolve();
    await flush();
    expect(notices).toEqual([{ deafened: true, micEnabled: false, shown: true }]);
    expect(mutes).toEqual([]);
  });

  it("avisa de volver a oír una vez y con el micrófono ya abierto, no al pulsar", async () => {
    const { controller, room, notices, mutes } = await joined();
    await press(controller);
    const gate = deferred();
    room.micOpenGate = gate;
    await press(controller);
    expect(controller.getSnapshot()?.deafened).toBe(false);
    expect(notices).toHaveLength(1);
    gate.resolve();
    await flush();
    expect(notices.slice(1)).toEqual([{ deafened: false, micEnabled: true, shown: false }]);
    expect(mutes).toEqual([]);
  });

  it("entrar no avisa, y silenciar estando ensordecido solo avisa de que se vuelve a hablar", async () => {
    const { controller, sounds, mutes } = await joined();
    expect(sounds()).toEqual([]);
    await press(controller);
    controller.toggleMute();
    await flush();
    expect(controller.getSnapshot()).toMatchObject({ muted: false, deafened: false });
    expect(sounds()).toEqual([true]);
    expect(mutes).toEqual([false]);
  });

  it("silenciar y volver a hablar no avisan", async () => {
    const { controller, sounds } = await joined();
    controller.toggleMute();
    await flush();
    controller.toggleMute();
    await flush();
    expect(sounds()).toEqual([]);
  });

  it("avisa de los dos estando ya silenciado", async () => {
    const { controller, sounds } = await joined();
    controller.toggleMute();
    await flush();
    await press(controller);
    await press(controller);
    expect(controller.getSnapshot()).toMatchObject({ muted: true, deafened: false });
    expect(sounds()).toEqual([true, false]);
  });

  it("avisa de los dos estando solo escuchando", async () => {
    const { controller, sounds } = await joined((r) => { r.micEnableError = denied(); });
    expect(controller.getSnapshot()?.listenOnly).toBe(true);
    await press(controller);
    expect(controller.getSnapshot()).toMatchObject({ deafened: true, listenOnly: true });
    await press(controller);
    expect(sounds()).toEqual([true, false]);
  });

  it("avisa de volver a oír aunque el permiso se deniegue al abrir el micrófono", async () => {
    const { controller, room, sounds } = await joined();
    await press(controller);
    room.micEnableError = denied();
    await press(controller);
    expect(controller.getSnapshot()).toMatchObject({ deafened: false, muted: true, listenOnly: true });
    expect(sounds()).toEqual([true, false]);
  });

  it("avisa de volver a oír en un canal cifrado sin cifrado activo", async () => {
    const api = {
      token: vi.fn(async () => ({ url: "ws://livekit.invalid", token: "prueba", room: "r", e2ee: true })),
      setMine: vi.fn(async () => undefined),
    };
    const room = new FakeRoom();
    owners.set(room.localParticipant, room);
    const participant = Object.assign(room.localParticipant, { isE2EEEnabled: false });
    Object.assign(room, { setE2EEEnabled: async (on: boolean) => { participant.isE2EEEnabled = on; } });
    const controller = new VoiceController(api, () => room as unknown as Room, async () => ({ worker: { terminate: vi.fn() } }) as never, () => true);
    live.push(controller);
    const sounds: boolean[] = [];
    controller.onDeafenToggled((deafened) => sounds.push(deafened));
    await controller.join({ ...A, e2ee: true }, undefined, "clave-de-prueba");
    await press(controller);
    participant.isE2EEEnabled = false;
    await press(controller);
    expect(controller.getSnapshot()).toMatchObject({ deafened: false, muted: true, notice: expect.any(String) });
    expect(sounds).toEqual([true, false]);
  });

  it("avisa de los dos si un moderador ya te tenía silenciado", async () => {
    const { controller, room, sounds } = await joined();
    block(room);
    await flush();
    expect(controller.getSnapshot()?.micBlocked).toBe(true);
    expect(sounds()).toEqual([]);
    await press(controller);
    await press(controller);
    expect(sounds()).toEqual([true, false]);
  });

  it("avisa de ensordecer si un moderador silencia a mitad del cambio", async () => {
    const { controller, room, sounds } = await joined();
    const gate = deferred();
    room.micGate = gate;
    await press(controller);
    block(room);
    gate.resolve();
    await flush();
    expect(controller.getSnapshot()).toMatchObject({ micBlocked: true, deafened: true });
    expect(sounds()).toEqual([true]);
  });

  it("avisa de volver a oír si un moderador silencia a mitad del cambio", async () => {
    const { controller, room, sounds } = await joined();
    await press(controller);
    const gate = deferred();
    room.micOpenGate = gate;
    controller.toggleDeafen();
    await vi.waitFor(() => expect(room.micPublishing).toBe(true));
    block(room);
    gate.resolve();
    await flush();
    expect(controller.getSnapshot()).toMatchObject({ micBlocked: true, deafened: false });
    expect(sounds()).toEqual([true, false]);
  });

  it.each([
    ["sin error", (room: FakeRoom) => { room.micDisableSilent = true; }],
    ["con error", (room: FakeRoom) => { room.micDisableFails = true; }],
  ])("si la pista no se corta al ensordecer no avisa de ninguno de los dos (%s)", async (_name, breakMic) => {
    const { controller, room, sounds } = await joined();
    breakMic(room);
    await press(controller);
    expect(controller.getSnapshot()).toMatchObject({ deafened: false, notice: expect.stringMatching(/sigue activo/) });
    expect(sounds()).toEqual([]);
  });

  const interruptions = [
    ["se sale de la sala", async (c: VoiceController) => { await c.leave(); }],
    ["se cambia de canal", async (c: VoiceController) => { await c.join(B); }],
    ["la sala se cae", async (_c: VoiceController, room: FakeRoom) => {
      room.emit(RoomEvent.Disconnected, DisconnectReason.SERVER_SHUTDOWN);
    }],
  ] as const;

  it.each(interruptions)("no avisa de ensordecer si %s antes de aplicarse", async (_name, interrupt) => {
    const { controller, room, sounds } = await joined();
    const gate = deferred();
    room.micGate = gate;
    await press(controller);
    await interrupt(controller, room);
    gate.resolve();
    await flush();
    expect(sounds()).toEqual([]);
  });

  it.each(interruptions)("no avisa de volver a oír si %s antes de aplicarse", async (_name, interrupt) => {
    const { controller, room, sounds } = await joined();
    await press(controller);
    const gate = deferred();
    room.micOpenGate = gate;
    await press(controller);
    await interrupt(controller, room);
    gate.resolve();
    await flush();
    expect(sounds()).toEqual([true]);
  });

  it("pulsar durante «Conectando…» no avisa, ni para ensordecer ni para volver a oír", async () => {
    const gates = [deferred(), deferred()];
    const pending = [...gates];
    const { controller, rooms, sounds } = listening((room) => { room.connectGate = pending.shift()!; });
    const s = () => controller.getSnapshot();
    const connecting = async (target: VoiceTarget, index: number) => {
      const joining = controller.join(target);
      await vi.waitFor(() => expect(rooms[index]?.connects).toBe(1));
      expect(s()?.status).toBe("connecting");
      controller.toggleDeafen();
      gates[index]!.resolve();
      await joining;
      await flush();
    };
    await connecting(A, 0);
    expect(s()).toMatchObject({ status: "connected", deafened: true });
    await connecting(B, 1);
    expect(s()).toMatchObject({ channelId: "cb", status: "connected", deafened: false });
    expect(sounds()).toEqual([]);
  });

  it("un suscriptor que falla no afecta al ensordecido ni a los demás, y la baja deja de avisar", async () => {
    const { controller, room, api } = await joined();
    const off = controller.onDeafenToggled(() => { throw new Error("sin audio"); });
    const other = vi.fn();
    const offOther = controller.onDeafenToggled(other);
    await press(controller);
    expect(room.micEnabled).toBe(false);
    expect(controller.getSnapshot()?.deafened).toBe(true);
    expect(api.setMine).toHaveBeenLastCalledWith("s1", true, true);
    expect(other).toHaveBeenCalledExactlyOnceWith(true);
    off();
    offOther();
    await press(controller);
    await press(controller);
    expect(other).toHaveBeenCalledTimes(1);
  });
});
