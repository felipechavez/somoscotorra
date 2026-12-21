import { EventEmitter } from "node:events";
import { RoomEvent, Track, type Room } from "livekit-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceController, type VoiceTarget } from "./controller";
import type { E2eeKit } from "./e2ee";
import { NoiseSettingsStore } from "./noise/settings";
import type { NoiseSuppressionProcessor, NoiseProcessorOptions } from "./noise/processor";

const A: VoiceTarget = { serverId: "s1", serverName: "Servidor", channelId: "ca", channelName: "sala-a" };
const B: VoiceTarget = { serverId: "s1", serverName: "Servidor", channelId: "cb", channelName: "sala-b" };
const SECRET: VoiceTarget = { ...A, channelId: "cs", channelName: "secreta", e2ee: true };

const NATIVE_OFF = { noiseSuppression: false, voiceIsolation: false, echoCancellation: true, autoGainControl: true };
const NATIVE_ON = { noiseSuppression: true, voiceIsolation: true, echoCancellation: true, autoGainControl: true };

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

/** Deja correr las microtareas y los temporizadores pendientes. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

class FakeAudioTrack {
  processor: unknown;
  setProcessorError: Error | null = null;
  setProcessorGate: ReturnType<typeof deferred<void>> | null = null;
  mediaStreamTrack = { stop: vi.fn() };
  setProcessor = vi.fn(async (processor: unknown) => {
    if (this.setProcessorGate) await this.setProcessorGate.promise;
    if (this.setProcessorError) throw this.setProcessorError;
    this.processor = processor;
  });
  stopProcessor = vi.fn(async () => {
    this.processor = undefined;
  });
  /** Captura actual (como `track.constraints` del SDK). */
  constraints: Record<string, unknown> = {
    deviceId: { ideal: "default" }, noiseSuppression: true, voiceIsolation: true, echoCancellation: true, autoGainControl: true,
  };
  isMuted = false;
  pendingDeviceChange = false;
  /** Objetos recibidos por `restartTrack` (el SDK los muta) y capturas efectivas tras cada reapertura. */
  received: Array<Record<string, unknown> | undefined> = [];
  applied: Array<Record<string, unknown>> = [];
  restartsWhileMuted = 0;
  /** Gancho que se ejecuta dentro de cada reapertura (para simular que el procesador falla al cambiar de micrófono). */
  onRestart: (() => void) | null = null;
  /** Como `LocalAudioTrack.restartTrack`: sin deviceId vuelve al predeterminado y muta el objeto recibido. */
  /** Dispositivos que ya no existen: abrirlos con `exact` falla como en el navegador. */
  missing = new Set<string>();
  restartTrack = vi.fn(async (options?: Record<string, unknown>) => {
    this.received.push(options);
    const wanted = (options?.deviceId as { exact?: string } | undefined)?.exact;
    if (wanted && this.missing.has(wanted)) throw new Error("OverconstrainedError");
    if (this.isMuted) this.restartsWhileMuted++;
    if (options) {
      options.deviceId ??= { ideal: "default" };
      this.constraints = options;
    }
    this.pendingDeviceChange = false;
    this.applied.push({ ...this.constraints });
    this.onRestart?.();
  });
  getProcessor() {
    return this.processor;
  }
}

interface FakePublication {
  source: Track.Source;
  kind: Track.Kind;
  trackSid: string;
  isDesired: boolean;
  isEncrypted: boolean;
  track: FakeAudioTrack;
  setSubscribed: ReturnType<typeof vi.fn>;
}

class FakeRoom extends EventEmitter {
  micCalls: boolean[] = [];
  /** Registro ordenado de lo que pasa en la sala, para comprobar el orden con el cifrado. */
  order: string[] = [];
  micEnabled = false;
  mic: FakePublication | null = null;
  screen: FakePublication | null = null;
  canPlaybackAudio = true;
  e2eeWorks = true;
  /** Se ejecuta con cada pista de micrófono nueva, para prepararle fallos o esperas. */
  onNewMic: ((track: FakeAudioTrack) => void) | null = null;
  disconnect = vi.fn(async () => undefined);
  remoteParticipants = new Map();
  localParticipant = {
    identity: "yo",
    name: "Yo",
    isE2EEEnabled: false,
    permissions: undefined,
    setMicrophoneEnabled: async (on: boolean) => {
      this.micCalls.push(on);
      this.order.push(`mic:${on}`);
      this.micEnabled = on;
      if (on && !this.mic) this.publishMic();
      else if (this.mic) {
        this.mic.track.isMuted = !on;
        if (on) {
          if (this.mic.track.pendingDeviceChange) await this.mic.track.restartTrack();
          this.emit(RoomEvent.TrackUnmuted, this.mic, this.localParticipant);
        }
      }
    },
    setScreenShareEnabled: async (on: boolean) => {
      if (on) {
        this.screen = this.makePublication(Track.Source.ScreenShare, Track.Kind.Video);
        this.emit(RoomEvent.LocalTrackPublished, this.screen);
        return this.screen;
      }
      this.screen = null;
      return undefined;
    },
    getTrackPublication: (source: Track.Source) =>
      source === Track.Source.Microphone ? (this.mic ?? undefined) : source === Track.Source.ScreenShare ? (this.screen ?? undefined) : undefined,
    get isMicrophoneEnabled() {
      return owner(this).micEnabled;
    },
  };
  makePublication(source: Track.Source, kind: Track.Kind): FakePublication {
    const track = new FakeAudioTrack();
    const saved = this.activeDevices.get("audioinput");
    if (saved && source === Track.Source.Microphone) track.constraints.deviceId = { exact: saved };
    if (source === Track.Source.Microphone) this.onNewMic?.(track);
    return {
      source, kind, trackSid: `t-${source}`, isDesired: true, isEncrypted: true, track, setSubscribed: vi.fn(),
    };
  }
  /** Publica un micrófono (o lo republica con una pista nueva, como tras una reconexión completa). */
  publishMic(): FakePublication {
    this.mic = this.makePublication(Track.Source.Microphone, Track.Kind.Audio);
    this.emit(RoomEvent.LocalTrackPublished, this.mic);
    return this.mic;
  }
  async connect() {
    this.order.push("connect");
  }
  async setE2EEEnabled(enabled: boolean) {
    this.order.push(`e2ee:${enabled}`);
    if (this.e2eeWorks) this.localParticipant.isE2EEEnabled = enabled;
  }
  activeDevices = new Map<string, string>();
  getActiveDevice(kind: string) {
    return this.activeDevices.get(kind);
  }
  /** Como el SDK: cambia el deviceId de la captura y la reabre (si está silenciada, lo aplaza hasta reactivarla). */
  async switchActiveDevice(kind: string, deviceId: string) {
    this.activeDevices.set(kind, deviceId);
    const mic = this.mic?.track;
    if (kind === "audioinput" && mic) {
      mic.constraints = { ...mic.constraints, deviceId: { exact: deviceId } };
      if (mic.isMuted) mic.pendingDeviceChange = true;
      else await mic.restartTrack();
    }
    return true;
  }
  async startAudio() {
    return undefined;
  }
}
const owners = new WeakMap<object, FakeRoom>();
const owner = (participant: object) => owners.get(participant)!;

/** Procesador falso: guarda sus opciones para poder provocar fallos y niveles. */
interface FakeProcessor {
  options: NoiseProcessorOptions;
  setThreshold: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

let live: VoiceController[] = [];

function setup(configure?: (room: FakeRoom) => void) {
  const rooms: FakeRoom[] = [];
  const processors: FakeProcessor[] = [];
  const settings = new NoiseSettingsStore();
  const api = {
    token: vi.fn(async (_s: string, channelId: string) => ({
      url: "ws://livekit.invalid", token: "prueba", room: "r", e2ee: channelId === "cs",
    })),
    setMine: vi.fn<(serverId: string, selfMute: boolean, selfDeaf: boolean) => Promise<void>>(async () => undefined),
  };
  const controller = new VoiceController(
    api,
    () => {
      const room = new FakeRoom();
      owners.set(room.localParticipant, room);
      configure?.(room);
      rooms.push(room);
      return room as unknown as Room;
    },
    async () => ({ keyProvider: {} as E2eeKit["keyProvider"], worker: { terminate: vi.fn() } as unknown as Worker }),
    () => true,
    (options) => {
      const processor: FakeProcessor = { options, setThreshold: vi.fn(), destroy: vi.fn(async () => undefined) };
      processors.push(processor);
      return processor as unknown as NoiseSuppressionProcessor;
    },
    settings,
  );
  controller.attach();
  live.push(controller);
  return { controller, api, rooms, processors, settings };
}

afterEach(() => {
  for (const c of live) c.detach();
  live = [];
  localStorage.clear();
  document.body.replaceChildren();
});

describe("VoiceController: supresión de ruido", () => {
  it("la aplica al publicar el micrófono, con la supresión nativa apagada en las cuatro opciones", async () => {
    const { controller, rooms, processors } = setup();
    await controller.join(A);
    await flush();
    const mic = rooms[0]!.mic!;
    expect(processors).toHaveLength(1);
    expect(processors[0]!.options.threshold).toBe(-50);
    expect(mic.track.setProcessor).toHaveBeenCalledWith(processors[0]);
    expect(mic.track.restartTrack).toHaveBeenCalledWith(expect.objectContaining(NATIVE_OFF));
    expect(controller.getSnapshot()?.noiseFilter).toBe("active");
  });

  it("la preferencia apagada no crea procesador y deja la sesión en off", async () => {
    const { controller, settings, processors } = setup();
    settings.setEnabled(false);
    await controller.join(A);
    await flush();
    expect(processors).toHaveLength(0);
    expect(controller.getSnapshot()?.noiseFilter).toBe("off");
  });

  it("no toca la pantalla compartida", async () => {
    const { controller, rooms, processors } = setup();
    await controller.join(A);
    await flush();
    await controller.toggleScreenShare();
    await flush();
    expect(rooms[0]!.screen!.track.setProcessor).not.toHaveBeenCalled();
    expect(rooms[0]!.screen!.track.restartTrack).not.toHaveBeenCalled();
    expect(processors).toHaveLength(1);
  });

  it("entrando en silencio, se aplica al abrir el micrófono por primera vez", async () => {
    const { controller, rooms, processors } = setup();
    await controller.join(A);
    await flush();
    controller.toggleMute();
    await flush();
    await controller.join(B); // conserva el silencio
    await flush();
    expect(rooms[1]!.mic).toBeNull();
    expect(processors).toHaveLength(1); // solo el de la primera sala
    expect(controller.getSnapshot()).toMatchObject({ muted: true, noiseFilter: "pending" });
    controller.toggleMute();
    await flush();
    expect(processors).toHaveLength(2);
    expect(controller.getSnapshot()?.noiseFilter).toBe("active");
  });

  it("con push-to-talk se aplica al pulsar el atajo por primera vez", async () => {
    const { controller, rooms, processors } = setup();
    controller.setPushToTalk(true);
    await controller.join(A);
    await flush();
    expect(rooms[0]!.mic).toBeNull();
    expect(controller.getSnapshot()?.noiseFilter).toBe("pending");
    controller.pushToTalk(true);
    await flush();
    expect(processors).toHaveLength(1);
    expect(controller.getSnapshot()?.noiseFilter).toBe("active");
  });

  it("apagar quita el procesador y devuelve las cuatro opciones nativas; encender lo vuelve a poner sin republicar", async () => {
    const { controller, rooms, settings, processors } = setup();
    await controller.join(A);
    await flush();
    const mic = rooms[0]!.mic!;
    settings.setEnabled(false);
    await flush();
    expect(mic.track.stopProcessor).toHaveBeenCalledTimes(1);
    expect(mic.track.restartTrack).toHaveBeenLastCalledWith(expect.objectContaining(NATIVE_ON));
    expect(processors[0]!.destroy).toHaveBeenCalled();
    expect(controller.getSnapshot()?.noiseFilter).toBe("off");
    settings.setEnabled(true);
    await flush();
    expect(processors).toHaveLength(2);
    expect(rooms[0]!.mic).toBe(mic); // sin republicar
    expect(rooms[0]!.micCalls).toEqual([true]);
    expect(controller.getSnapshot()).toMatchObject({ noiseFilter: "active", status: "connected", muted: false });
  });

  it("el umbral cambia en marcha sin recrear el procesador", async () => {
    const { controller, settings, processors } = setup();
    await controller.join(A);
    await flush();
    settings.setThreshold(-35);
    expect(processors[0]!.setThreshold).toHaveBeenCalledWith(-35);
    await flush();
    expect(processors).toHaveLength(1);
  });

  it("si falla al cargar, usa la nativa sin «solo escuchando», sin silenciar y sin tocar el aviso", async () => {
    const { controller, rooms, processors } = setup((room) => {
      room.onNewMic = (track) => (track.setProcessorError = new Error("sin soporte"));
    });
    await controller.join(A);
    await flush();
    const state = controller.getSnapshot()!;
    expect(state.noiseFilter).toBe("fallback");
    expect(state).toMatchObject({ listenOnly: false, muted: false, notice: null, status: "connected" });
    expect(rooms[0]!.mic!.track.restartTrack).not.toHaveBeenCalledWith(expect.objectContaining(NATIVE_OFF));
    expect(processors[0]!.destroy).toHaveBeenCalled();
    expect(rooms[0]!.micEnabled).toBe(true);
  });

  it("un fallo durante la llamada pasa a la nativa, encola stopProcessor y no se reintenta solo", async () => {
    const { controller, rooms, processors, settings } = setup();
    await controller.join(A);
    await flush();
    const mic = rooms[0]!.mic!;
    processors[0]!.options.onFailure("processor");
    expect(controller.getSnapshot()?.noiseFilter).toBe("fallback");
    await flush();
    expect(mic.track.stopProcessor).toHaveBeenCalledTimes(1);
    expect(mic.track.restartTrack).toHaveBeenLastCalledWith(expect.objectContaining(NATIVE_ON));
    expect(processors[0]!.destroy).toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({ listenOnly: false, muted: false, notice: null, status: "connected" });
    // Una republicación no vuelve a intentarlo...
    rooms[0]!.publishMic();
    await flush();
    expect(processors).toHaveLength(1);
    expect(controller.getSnapshot()?.noiseFilter).toBe("fallback");
    // ...pero apagar y encender sí.
    settings.setEnabled(false);
    await flush();
    settings.setEnabled(true);
    await flush();
    expect(processors).toHaveLength(2);
    expect(controller.getSnapshot()?.noiseFilter).toBe("active");
  });

  it("un fallo conservado vuelve a intentarse al volver a entrar", async () => {
    const { controller, processors } = setup();
    await controller.join(A);
    await flush();
    processors[0]!.options.onFailure("silent");
    await flush();
    await controller.join(B);
    await flush();
    expect(processors).toHaveLength(2);
    expect(controller.getSnapshot()?.noiseFilter).toBe("active");
  });

  it("varios cambios rápidos dejan el último valor pedido", async () => {
    const { controller, rooms, settings } = setup();
    await controller.join(A);
    await flush();
    for (const enabled of [false, true, false, true, false]) settings.setEnabled(enabled);
    await flush();
    expect(controller.getSnapshot()?.noiseFilter).toBe("off");
    expect(rooms[0]!.mic!.track.processor).toBeUndefined();
    for (const enabled of [true, false, true]) settings.setEnabled(enabled);
    await flush();
    expect(controller.getSnapshot()?.noiseFilter).toBe("active");
    expect(rooms[0]!.mic!.track.processor).toBeDefined();
  });

  it("silenciar durante la carga corta el micrófono sin esperar al procesador", async () => {
    const gate = deferred();
    const { controller, rooms } = setup((room) => {
      room.onNewMic = (track) => (track.setProcessorGate = gate);
    });
    await controller.join(A);
    await flush();
    expect(controller.getSnapshot()?.noiseFilter).toBe("pending");
    controller.toggleMute();
    await flush();
    expect(rooms[0]!.micCalls.at(-1)).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({ muted: true, noiseFilter: "pending" });
    gate.resolve();
    await flush();
    expect(controller.getSnapshot()?.noiseFilter).toBe("active");
  });

  it("republicar la misma pista no duplica el procesador; una pista nueva sí lo recibe", async () => {
    const { controller, rooms, processors } = setup();
    await controller.join(A);
    await flush();
    const room = rooms[0]!;
    room.emit(RoomEvent.LocalTrackPublished, room.mic);
    await flush();
    expect(processors).toHaveLength(1);
    expect(room.mic!.track.setProcessor).toHaveBeenCalledTimes(1);
    const next = room.publishMic();
    await flush();
    expect(processors).toHaveLength(2);
    expect(processors[0]!.destroy).toHaveBeenCalled();
    expect(next.track.setProcessor).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()?.noiseFilter).toBe("active");
  });

  it("salir durante la carga destruye el procesador y no apaga la nativa", async () => {
    const { controller, rooms, processors, settings } = setup();
    settings.setEnabled(false);
    await controller.join(A);
    await flush();
    const mic = rooms[0]!.mic!;
    const gate = deferred();
    mic.track.setProcessorGate = gate;
    settings.setEnabled(true);
    await flush();
    void controller.leave();
    gate.resolve();
    await flush();
    expect(processors[0]!.destroy).toHaveBeenCalled();
    expect(mic.track.restartTrack).not.toHaveBeenCalledWith(expect.objectContaining(NATIVE_OFF));
    expect(controller.getSnapshot()).toBeNull();
  });

  it("el nivel llega por su suscripción sin cambiar getSnapshot, y la baja funciona", async () => {
    const { controller, processors } = setup();
    await controller.join(A);
    await flush();
    const snapshot = controller.getSnapshot();
    const sessionListener = vi.fn();
    const levelListener = vi.fn();
    controller.subscribe(sessionListener);
    const off = controller.subscribeLevel(levelListener);
    processors[0]!.options.onLevel?.({ type: "level", level: -30, open: true });
    expect(levelListener).toHaveBeenCalledTimes(1);
    expect(controller.getLevel()).toEqual({ type: "level", level: -30, open: true });
    expect(sessionListener).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toBe(snapshot);
    off();
    processors[0]!.options.onLevel?.({ type: "level", level: -20, open: true });
    expect(levelListener).toHaveBeenCalledTimes(1);
  });

  it("al salir el nivel vuelve al suelo y un nivel tardío del procesador viejo se ignora", async () => {
    const { controller, processors } = setup();
    await controller.join(A);
    await flush();
    processors[0]!.options.onLevel?.({ type: "level", level: -30, open: true });
    await controller.leave();
    expect(controller.getLevel()).toMatchObject({ level: -100, open: false });
    processors[0]!.options.onLevel?.({ type: "level", level: -10, open: true });
    expect(controller.getLevel().level).toBe(-100);
  });

  it("canal cifrado: el procesador se conecta después de activar el cifrado y la pista consta como cifrada", async () => {
    const { controller, rooms, processors } = setup();
    await controller.join(SECRET, undefined, "clave-ficticia");
    await flush();
    const room = rooms[0]!;
    expect(room.order).toEqual(["connect", "e2ee:true", "mic:true"]);
    expect(room.mic!.isEncrypted).toBe(true);
    expect(processors).toHaveLength(1);
    expect(room.mic!.track.setProcessor).toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({ e2ee: true, noiseFilter: "active", notice: null });
  });

  it("canal cifrado: si el cifrado no está activo, no se publica nada ni se crea procesador", async () => {
    const { controller, rooms, processors } = setup();
    // La sala nueva no consigue activar el cifrado: no se entra.
    const original = FakeRoom.prototype.setE2EEEnabled;
    FakeRoom.prototype.setE2EEEnabled = async function (this: FakeRoom) {
      this.order.push("e2ee:false");
    };
    try {
      await controller.join(SECRET, undefined, "clave-ficticia");
      await flush();
    } finally {
      FakeRoom.prototype.setE2EEEnabled = original;
    }
    expect(rooms[0]!.micCalls).toEqual([]);
    expect(processors).toHaveLength(0);
  });
});

describe("VoiceController: la supresión conserva el dispositivo y la privacidad (RF-09)", () => {
  const four = (off: boolean) => ({ noiseSuppression: !off, voiceIsolation: !off, echoCancellation: true, autoGainControl: true });

  it("cada reapertura es un objeto nuevo con el dispositivo actual; no se muta nada compartido", async () => {
    const { controller, rooms, settings } = setup();
    await controller.join(A);
    await flush();
    settings.setEnabled(false);
    await flush();
    settings.setEnabled(true);
    await flush();
    const received = rooms[0]!.mic!.track.received;
    expect(received.length).toBeGreaterThanOrEqual(3);
    expect(new Set(received).size).toBe(received.length);
    expect(NATIVE_OFF).toEqual({ noiseSuppression: false, voiceIsolation: false, echoCancellation: true, autoGainControl: true });
    expect(NATIVE_ON).toEqual({ noiseSuppression: true, voiceIsolation: true, echoCancellation: true, autoGainControl: true });
  });

  it("cambio de micrófono con la supresión activa: sigue activa y no vuelve al predeterminado", async () => {
    const { controller, rooms, processors } = setup();
    await controller.join(A);
    await flush();
    await controller.setDevice("audioinput", "mic-2");
    await flush();
    const track = rooms[0]!.mic!.track;
    expect(track.applied.at(-1)).toMatchObject({ deviceId: { exact: "mic-2" }, ...four(true) });
    expect(controller.getSnapshot()).toMatchObject({ inputId: "mic-2", noiseFilter: "active" });
    expect(processors).toHaveLength(1);
  });

  it("alternar la supresión conserva el micrófono elegido", async () => {
    const { controller, rooms, settings } = setup();
    await controller.join(A);
    await flush();
    await controller.setDevice("audioinput", "mic-2");
    settings.setEnabled(false);
    await flush();
    const track = rooms[0]!.mic!.track;
    expect(track.applied.at(-1)).toMatchObject({ deviceId: { exact: "mic-2" }, ...four(false) });
    settings.setEnabled(true);
    await flush();
    expect(track.applied.at(-1)).toMatchObject({ deviceId: { exact: "mic-2" }, ...four(true) });
    expect(track.applied.every((c) => JSON.stringify(c.deviceId) !== JSON.stringify({ ideal: "default" }) || c === track.applied[0])).toBe(true);
  });

  it("entrando con un micrófono guardado, aplicar el dispositivo y la supresión conservan ese micrófono", async () => {
    localStorage.setItem("somoscotorra.voice.input", "mic-guardado");
    const { controller, rooms } = setup();
    await controller.join(A);
    await flush();
    await flush();
    const track = rooms[0]!.mic!.track;
    expect(track.constraints.deviceId).toEqual({ exact: "mic-guardado" });
    expect(track.applied.at(-1)).toMatchObject({ deviceId: { exact: "mic-guardado" }, ...four(true) });
    expect(controller.getSnapshot()).toMatchObject({ noiseFilter: "active" });
  });

  it("cambio de micrófono estando silenciado: se aplaza y, al reactivar, la supresión sigue con el nuevo", async () => {
    const { controller, rooms } = setup();
    await controller.join(A);
    await flush();
    controller.toggleMute();
    await flush();
    const track = rooms[0]!.mic!.track;
    await controller.setDevice("audioinput", "mic-2");
    await flush();
    expect(track.restartsWhileMuted).toBe(0);
    controller.toggleMute();
    await flush();
    expect(track.applied.at(-1)).toMatchObject({ deviceId: { exact: "mic-2" }, ...four(true) });
    expect(controller.getSnapshot()).toMatchObject({ muted: false, noiseFilter: "active" });
  });

  it("si el procesador falla al cambiar de micrófono, el nuevo sigue transmitiendo con la nativa", async () => {
    const { controller, rooms, processors } = setup();
    await controller.join(A);
    await flush();
    const track = rooms[0]!.mic!.track;
    // Mientras el SDK reabre la captura, el procesador no consigue reiniciarse.
    track.onRestart = () => {
      track.onRestart = null;
      processors[0]!.options.onFailure("restart");
    };
    await controller.setDevice("audioinput", "mic-2");
    await flush();
    expect(track.stopProcessor).toHaveBeenCalledTimes(1);
    expect(track.applied.at(-1)).toMatchObject({ deviceId: { exact: "mic-2" }, ...four(false) });
    expect(controller.getSnapshot()).toMatchObject({ noiseFilter: "fallback", muted: false, listenOnly: false, notice: null });
    expect(rooms[0]!.micEnabled).toBe(true);
  });

  it("silenciado, alternar la supresión no reabre la captura hasta reactivar el micrófono", async () => {
    const { controller, rooms, settings } = setup();
    await controller.join(A);
    await flush();
    controller.toggleMute();
    await flush();
    const track = rooms[0]!.mic!.track;
    const before = track.received.length;
    settings.setEnabled(false);
    await flush();
    expect(track.stopProcessor).toHaveBeenCalled();
    expect(track.received.length).toBe(before);
    expect(controller.getSnapshot()?.noiseFilter).toBe("off");
    controller.toggleMute();
    await flush();
    expect(track.restartsWhileMuted).toBe(0);
    expect(track.applied.at(-1)).toMatchObject(four(false));
    expect(track.received.length).toBe(before + 1);
  });

  it("si el procesador falla mientras carga, no se apaga la supresión nativa", async () => {
    const gate = deferred<void>();
    const { controller, rooms, processors } = setup((room) => {
      room.onNewMic = (track) => (track.setProcessorGate = gate);
    });
    await controller.join(A);
    await flush();
    processors[0]!.options.onFailure("processor");
    gate.resolve();
    await flush();
    const track = rooms[0]!.mic!.track;
    expect(track.applied.some((c) => c.noiseSuppression === false)).toBe(false);
    expect(controller.getSnapshot()?.noiseFilter).toBe("fallback");
  });

  it("si la sesión se cierra por un fallo ajeno, noiseFilter no queda en active", async () => {
    const { controller } = setup();
    await controller.join(A);
    await flush();
    controller.terminate("El canal se ha borrado.");
    expect(controller.getSnapshot()).toMatchObject({ status: "disconnected", noiseFilter: "off" });
  });

  it("si el micrófono elegido ya no existe, reabre con el predeterminado y no deja la captura sin pista", async () => {
    const { controller, rooms, settings } = setup();
    await controller.join(A);
    await flush();
    const track = rooms[0]!.mic!.track;
    track.constraints = { ...track.constraints, deviceId: { exact: "mic-desaparecido" } };
    track.missing.add("mic-desaparecido");
    const before = track.received.length;
    settings.setEnabled(false);
    await flush();
    expect(track.received.length).toBe(before + 2);
    expect(track.received.at(-1)!.deviceId).toEqual({ ideal: "default" });
    expect(track.applied.at(-1)).toMatchObject({ ...four(false), deviceId: { ideal: "default" } });
    expect(controller.getSnapshot()).toMatchObject({ noiseFilter: "off", muted: false, listenOnly: false });
  });

  it("noiseFilter no notifica si no cambia", async () => {
    const { controller, rooms } = setup();
    await controller.join(A);
    await flush();
    const listener = vi.fn();
    controller.subscribe(listener);
    rooms[0]!.emit(RoomEvent.TrackUnmuted, rooms[0]!.mic, rooms[0]!.localParticipant);
    await flush();
    expect(listener).not.toHaveBeenCalled();
  });

  it("si el SDK ya no tiene el procesador en la pista, se vuelve a conectar", async () => {
    const { controller, rooms, processors } = setup();
    await controller.join(A);
    await flush();
    const track = rooms[0]!.mic!.track;
    track.processor = undefined; // el SDK lo destruyó
    rooms[0]!.emit(RoomEvent.LocalTrackPublished, rooms[0]!.mic);
    await flush();
    expect(processors).toHaveLength(2);
    expect(track.processor).toBe(processors[1]);
  });
});
