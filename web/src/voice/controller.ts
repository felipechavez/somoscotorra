import { LogLevel, Room, RoomEvent, Track, setLogLevel } from "livekit-client";
import type { AudioCaptureOptions, LocalAudioTrack, LocalTrackPublication, Participant, RemoteParticipant, RemoteTrack, RemoteTrackPublication } from "livekit-client";
import { voiceApi } from "../api/client";
import { ApiError } from "../api/errors";
import { noiseSettings as defaultNoiseSettings, type NoiseSettingsStore } from "./noise/settings";
import { NoiseSuppressionProcessor, type NoiseProcessorOptions } from "./noise/processor";
import type { GateLevelMessage } from "./noise/gate";
import { loadDevice, saveDevice, supportsOutputSelection, type DeviceKind } from "./devices";
import {
  E2EE_MODE_CHANGED_TEXT, E2EE_NOT_ENCRYPTED_TEXT, E2EE_PASSWORD_REQUIRED_TEXT, E2EE_SETUP_FAILED_TEXT, E2EE_UNSUPPORTED_TEXT,
  createE2eeKit, disposeKit, isKeyError, remoteStatus, supportsE2ee, type E2eeKit, type EncryptionStatus,
} from "./e2ee";
import { CONNECT_FAILED_TEXT, SCREEN_STOPPED_BY_MOD_TEXT, SERVER_MUTED_TEXT, disconnectText, joinErrorText, micErrorText } from "./messages";
import { canPublishMic, canPublishScreen } from "./permissions";
import { openMicProbe, type MicProbe } from "./micProbe";
import {
  SCREEN_CAPTURE, SCREEN_FAILED_TEXT, SCREEN_NO_AUDIO_TEXT, SCREEN_PUBLISH, isScreenShareCancel, wantsSubscription,
  type ScreenStream,
} from "./screen";

export interface VoiceTarget {
  serverId: string;
  serverName: string;
  channelId: string;
  channelName: string;
  /** Canal con cifrado de extremo a extremo: hace falta la contraseña del canal (se pide a la interfaz, nunca va al servidor). */
  e2ee?: boolean;
}

export interface DeviceOption {
  deviceId: string;
  label: string;
}

/**
 * Estado de la supresión de ruido propia: `off` (apagada), `pending` (sin micrófono publicado o cargando), `active` (RNNoise y
 * puerta en la pista) o `fallback` (falló: se usa la supresión del navegador).
 */
export type NoiseFilterState = "off" | "pending" | "active" | "fallback";

/** Nivel que mide la puerta (dB) y si deja pasar el audio. Se publica aparte del estado de la sesión. */
export type NoiseLevel = GateLevelMessage;

export type VoiceStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

/** Lo que la interfaz necesita saber de la sesión de voz propia. `null` en el controlador = no hay sesión. */
export interface VoiceSession extends VoiceTarget {
  status: VoiceStatus;
  /** Silencio pedido por el usuario. Al ensordecerse no cambia: es lo que se restaura al dejar de estarlo. */
  muted: boolean;
  deafened: boolean;
  /** Sin micrófono (permiso denegado o ausente): se oye pero no se habla. */
  listenOnly: boolean;
  /** El navegador bloqueó la reproducción automática: hace falta un gesto del usuario. */
  audioBlocked: boolean;
  notice: string | null;
  error: string | null;
  /** False si volver a entrar no tiene sentido (se perdió el acceso al servidor o al canal). */
  canRetry: boolean;
  /** userId de quienes hablan ahora mismo (incluido el propio). */
  speaking: readonly string[];
  inputs: readonly DeviceOption[];
  outputs: readonly DeviceOption[];
  inputId: string;
  outputId: string;
  /** Transmisiones de pantalla de la sala (la propia incluida). */
  streams: readonly ScreenStream[];
  /** userId de las transmisiones que se están viendo, en el orden en que se eligieron (solo esas tienen el vídeo suscrito; la propia es una vista previa local). */
  watching: readonly string[];
  /**
   * El usuario eligió la vista de transmisiones. Mientras además esté en pantalla (ver `attachStage`), se miran solas todas
   * las disponibles, salvo las cerradas a mano.
   */
  stageOpen: boolean;
  /** userId de la única transmisión mirada cuyo audio de pantalla se pide; null = ninguna. Nunca es la propia. */
  listening: string | null;
  /** Estás compartiendo pantalla. */
  screenSharing: boolean;
  /** Se está abriendo el diálogo del navegador o publicando. */
  screenPending: boolean;
  /** Aviso discreto de la pantalla compartida (sin audio, fallo al iniciar, cortada por un moderador). */
  screenNotice: string | null;
  /** Un moderador te ha silenciado en el servidor: LiveKit ya no deja publicar el micrófono. */
  micBlocked: boolean;
  /** False si LiveKit ya no deja publicar pantalla (un moderador la cortó): se recupera al volver a entrar. */
  screenAllowed: boolean;
  /** El canal usa cifrado de extremo a extremo: no se publica nada sin cifrar. */
  e2ee: boolean;
  /** Estado de cifrado por userId (solo con e2ee). Quien aún no publica nada no aparece. */
  encryption: Readonly<Record<string, EncryptionStatus>>;
  /** Modo push-to-talk (solo escritorio): el micrófono solo transmite mientras se mantiene el atajo. */
  pushToTalk: boolean;
  /** Estás transmitiendo por push-to-talk ahora mismo (atajo pulsado y micrófono abierto). */
  transmitting: boolean;
  /** Supresión de ruido propia (RNNoise y puerta). Su aviso lo pinta la interfaz a partir de este campo, no de `notice`. */
  noiseFilter: NoiseFilterState;
}

/** Espera máxima a que se apliquen los dispositivos guardados antes de tocar la captura. */
const DEVICES_WAIT_MS = 3000;
const NO_LEVEL: NoiseLevel = { type: "level", level: -100, open: false };

const NO_ENCRYPTION = {} as const;
const NO_WATCHING: readonly string[] = [];
const NO_SCREEN = {
  streams: [], stageOpen: false, watching: NO_WATCHING, listening: null, screenSharing: false, screenPending: false, screenNotice: null, screenAllowed: true,
} as const;
/** Una pista de pantalla que desaparece poco antes de perder el permiso se atribuye al moderador, llegue primero el aviso que llegue. */
const SCREEN_REVOKE_WINDOW_MS = 5000;

interface VoiceApi {
  token: typeof voiceApi.token;
  setMine: typeof voiceApi.setMine;
}

const SIGNAL_MAX_ATTEMPTS = 8;
const SIGNAL_FAILED_TEXT = "No se pudo avisar de tu estado de silencio a los demás. Tu micrófono sí está como lo ves aquí.";
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => (resolve = res));
  return { promise, resolve };
}
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// El token viaja en la URL de señalización: la librería no debe escribir nada en la consola.
setLogLevel(LogLevel.silent);

/**
 * Sesión de voz de la pestaña: una sola sala de LiveKit a la vez. Vive fuera de React; el proveedor
 * se suscribe con `subscribe`/`getSnapshot`. Nunca escribe el token ni la URL en la consola.
 */
export class VoiceController {
  private session: VoiceSession | null = null;
  private room: Room | null = null;
  private generation = 0;
  private deaf = false;
  private container: HTMLElement | null = null;
  private readonly audio = new Map<string, HTMLMediaElement>();
  /** Elemento en el que se reproduce cada pista: el SDK puede soltarlo antes de avisar y `detach()` ya no lo devuelve. */
  private readonly attached = new WeakMap<RemoteTrack, HTMLMediaElement>();
  /** Vídeo de pantalla recibido, por identidad de quien transmite (solo existe mientras se mira). */
  private readonly videoTracks = new Map<string, RemoteTrack>();
  /** Elementos <video> de la interfaz donde pintar cada transmisión. */
  private readonly sinks = new Map<string, HTMLVideoElement>();
  private pendingWatch: string | null = null;
  /** Captura abierta solo para tener el permiso mientras se entra (ver micProbe). Nunca se publica. */
  private probe: MicProbe | null = null;
  /**
   * Identidad de cada emisión en curso, por userId: la remota es su trackSid (no cambia al reconectar quien mira) y la propia,
   * su pista local (que se conserva al republicarla). Dejar de compartir y volver a empezar da una identidad nueva.
   */
  private readonly shares = new Map<string, unknown>();
  /** Emisiones cerradas a mano con la vista abierta: no se reabren solas. */
  private readonly dismissed = new Set<unknown>();
  /** Vistas de transmisiones montadas ahora mismo. Sin ninguna, nada se mira solo. */
  private stages = 0;
  private screenBusy = false;
  private readonly listeners = new Set<() => void>();
  private readonly muteListeners = new Set<(muted: boolean) => void>();
  private readonly deafenListeners = new Set<(deafened: boolean) => void>();
  /** Cola de las operaciones del micrófono: dos `setMicrophoneEnabled` de una sala nunca se solapan. */
  private queue: Promise<void> = Promise.resolve();
  /**
   * Silencio y ensordecido pedidos por el usuario y aún sin aplicar (la interfaz no los muestra hasta que son verdad).
   * Sobrevive a cambiar de sala o volver a entrar; `null` = manda lo que se muestra.
   */
  private intent: { muted: boolean; deafened: boolean } | null = null;
  /** Sala cuyo micrófono se está abriendo al entrar. */
  private openingRoom: Room | null = null;
  private desired: { selfMute: boolean; selfDeaf: boolean } | null = null;
  private sending = false;
  private screenEndedAt = 0;
  /**
   * Contraseña del canal e2ee de la sesión actual. Solo en memoria de esta pestaña: no se serializa, no está en el
   * snapshot ni en el estado de React, y se olvida al salir a propósito, al cambiar de canal y al cerrar sesión.
   * Se conserva mientras la sesión se reconecta o se reintenta.
   */
  private password: { channelId: string; value: string } | null = null;
  private kit: E2eeKit | null = null;
  /** userId de quienes no se pueden descifrar (contraseña distinta), de la sala actual. */
  private readonly decryptFailures = new Set<string>();
  /** Modo push-to-talk activo (lo fijan los ajustes de escritorio) y atajo pulsado ahora mismo. */
  private pttActive = false;
  private pttHeld = false;
  /** Cola propia de la supresión de ruido: aparte de la del micrófono, para no retrasar el silencio. */
  private noiseQueue: Promise<void> = Promise.resolve();
  /** Procesador en intento de conexión o conectado, y la pista del micrófono a la que está unido. */
  private noise: { processor: NoiseSuppressionProcessor; track: LocalAudioTrack; connected: boolean } | null = null;
  /** La supresión falló en esta sesión: no se reintenta hasta apagar y encender o volver a entrar. */
  private noiseFailed = false;
  /** Si la captura de cada pista de micrófono se abrió con la supresión nativa apagada (no hay forma de leerlo de la pista). */
  private readonly nativeOff = new WeakMap<LocalAudioTrack, boolean>();
  /** Se resuelve cuando ya se aplicaron los dispositivos guardados: el procesador no debe reabrir el micrófono antes. */
  private devicesApplied = deferred();
  private lastNoiseEnabled: boolean;
  private level: NoiseLevel = NO_LEVEL;
  private readonly levelListeners = new Set<() => void>();
  private unsubscribeNoise: (() => void) | null = null;

  constructor(
    private readonly api: VoiceApi = voiceApi,
    private readonly createRoom: (kit?: E2eeKit) => Room = (kit) =>
      new Room({ adaptiveStream: true, dynacast: true, ...(kit ? { e2ee: kit } : {}) }),
    private readonly createE2ee: (channelId: string, password: string) => Promise<E2eeKit> = createE2eeKit,
    private readonly e2eeSupported: () => boolean = supportsE2ee,
    private readonly createNoise: (options: NoiseProcessorOptions) => NoiseSuppressionProcessor = (options) => new NoiseSuppressionProcessor(options),
    private readonly noiseSettings: NoiseSettingsStore = defaultNoiseSettings,
  ) {
    this.lastNoiseEnabled = noiseSettings.getSnapshot().enabled;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): VoiceSession | null => this.session;

  /** Avisa cuando silenciarse o volver a hablar con `toggleMute` ya se ha aplicado. Devuelve la función que da de baja. */
  onMuteToggled = (listener: (muted: boolean) => void): (() => void) => {
    this.muteListeners.add(listener);
    return () => this.muteListeners.delete(listener);
  };

  /** Avisa cuando ensordecerse o volver a oír con `toggleDeafen` ya se ha aplicado. Devuelve la función que da de baja. */
  onDeafenToggled = (listener: (deafened: boolean) => void): (() => void) => {
    this.deafenListeners.add(listener);
    return () => this.deafenListeners.delete(listener);
  };

  /** Nivel de la puerta de ruido, unas 20 veces por segundo. Suscripción aparte: no pasa por `getSnapshot`. */
  subscribeLevel = (listener: () => void): (() => void) => {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  };

  getLevel = (): NoiseLevel => this.level;

  /** Al cerrar la pestaña se avisa a LiveKit, para que el resto vea la salida enseguida. */
  private readonly onPageHide = () => {
    void this.room?.disconnect().catch(() => undefined);
  };

  attach(): void {
    window.addEventListener("pagehide", this.onPageHide);
    this.unsubscribeNoise?.();
    this.unsubscribeNoise = this.noiseSettings.subscribe(this.onNoiseSettings);
  }

  /** Desmontaje (cierre de sesión): se sale de la sala y se limpia todo. */
  detach(): void {
    window.removeEventListener("pagehide", this.onPageHide);
    this.unsubscribeNoise?.();
    this.unsubscribeNoise = null;
    this.leave();
    this.container?.remove();
    this.container = null;
  }

  /**
   * `watch`: transmisión (userId) que se abre en cuanto la sala la publique, para el botón «Ver» de quien aún no está dentro;
   * abre además la vista de transmisiones.
   */
  async join(target: VoiceTarget, watch?: string, password?: string): Promise<void> {
    const current = this.session;
    // Una contraseña nueva para el mismo canal es una reentrada (reintroducir la contraseña).
    if (current && current.channelId === target.channelId && current.status !== "disconnected" && password === undefined) return;
    const wanted = this.intent;
    this.intent = null;
    const generation = this.reset();
    const closing = this.closeRoom();
    const e2ee = !!target.e2ee;
    if (!e2ee) this.password = null;
    else if (password !== undefined) this.password = { channelId: target.channelId, value: password };
    else if (this.password?.channelId !== target.channelId) this.password = null;
    // Cambiar de canal o volver a entrar conserva el silencio y el ensordecido, como en Discord.
    // Manda la última pulsación, aunque no diera tiempo a aplicarla.
    const muted = wanted?.muted ?? current?.muted ?? false;
    const deafened = wanted?.deafened ?? current?.deafened ?? false;
    this.deaf = deafened;
    this.pendingWatch = watch ?? null;
    const stageOpen = watch !== undefined || (current?.stageOpen ?? false);
    this.set({
      ...target, e2ee, encryption: NO_ENCRYPTION, status: "connecting", muted, deafened, listenOnly: false, audioBlocked: false,
      notice: null, error: null, canRetry: true, speaking: [], inputs: [], outputs: [], inputId: "", outputId: "",
      micBlocked: false, pushToTalk: this.pttActive, transmitting: false, ...NO_SCREEN, stageOpen,
      noiseFilter: this.noiseSettings.getSnapshot().enabled ? "pending" : "off",
    });
    await closing;
    if (generation !== this.generation) return;

    const secret = e2ee && this.password?.channelId === target.channelId ? this.password.value : null;
    if (e2ee && !this.e2eeSupported()) return this.fail(E2EE_UNSUPPORTED_TEXT, false);
    if (e2ee && secret === null) return this.fail(E2EE_PASSWORD_REQUIRED_TEXT);

    // El permiso de micrófono va ANTES de conectar (también silenciado o ensordecido): sin él, Firefox solo reúne
    // candidatos IPv6 de enlace local y la conexión no se establece. Y antes del token, para que no caduque esperando.
    const { probe, unavailable } = await openMicProbe(loadDevice("audioinput"));
    if (generation !== this.generation) {
      // Salió o eligió otro canal con el aviso de permiso abierto.
      probe?.stop();
      return;
    }
    this.probe = probe;

    let grant;
    try {
      grant = await this.api.token(target.serverId, target.channelId);
    } catch (error) {
      if (generation === this.generation) this.fail(joinErrorText(error), !(error instanceof ApiError && error.status === 404));
      return;
    }
    if (generation !== this.generation) return;

    // Defensa en profundidad: el servidor dice en qué modo está el canal AHORA. Si no es el que el cliente creía (la lista
    // estaba desactualizada o un admin acaba de cambiarlo), no se conecta ni se publica nada: se reintenta con el modo real.
    if (!!grant.e2ee !== e2ee) {
      this.password = null;
      this.patch({ e2ee: !!grant.e2ee });
      this.fail(E2EE_MODE_CHANGED_TEXT);
      return;
    }

    let kit: E2eeKit | null = null;
    if (e2ee && secret !== null) {
      try {
        kit = await this.createE2ee(target.channelId, secret);
      } catch {
        if (generation === this.generation) this.fail(E2EE_SETUP_FAILED_TEXT);
        return;
      }
      if (generation !== this.generation) {
        disposeKit(kit);
        return;
      }
    }
    const room = this.createRoom(kit ?? undefined);
    this.room = room;
    this.kit = kit;
    this.wire(room);
    try {
      // Suscripción manual: el micrófono se pide al aparecer y la pantalla solo cuando alguien la mira (ver syncSubscriptions).
      await room.connect(grant.url, grant.token, { autoSubscribe: false });
    } catch {
      if (generation === this.generation && this.room === room) {
        this.room = null;
        room.removeAllListeners();
        void room.disconnect().catch(() => undefined);
        disposeKit(kit);
        this.kit = null;
        this.fail(CONNECT_FAILED_TEXT);
      }
      return;
    }
    if (generation !== this.generation) {
      // Mientras conectaba, el usuario eligió otro canal o salió: esta sala sobra.
      room.removeAllListeners();
      void room.disconnect().catch(() => undefined);
      disposeKit(kit);
      return;
    }

    if (e2ee) {
      // El cifrado se activa ANTES de publicar nada. Si no queda activo, no se entra: no hay vuelta a medios sin cifrar.
      try {
        await room.setE2EEEnabled(true);
      } catch {
        // Se comprueba justo debajo.
      }
      if (generation !== this.generation) {
        room.removeAllListeners();
        void room.disconnect().catch(() => undefined);
        disposeKit(kit);
        return;
      }
      if (!room.localParticipant.isE2EEEnabled) {
        this.room = null;
        room.removeAllListeners();
        void room.disconnect().catch(() => undefined);
        disposeKit(kit);
        this.kit = null;
        this.fail(E2EE_SETUP_FAILED_TEXT);
        return;
      }
    }

    this.patch({ status: "connected", audioBlocked: !room.canPlaybackAudio });
    this.syncEncryption(room);
    this.syncSubscriptions(room);
    this.syncStreams(room);
    // Un token con silencio de servidor llega sin permiso de micrófono: ni se intenta publicar.
    this.syncPermissions(room);
    if (this.session?.micBlocked) {
      this.dropProbe();
      return this.finishJoin(room, generation);
    }
    // Manda lo que se muestra ahora, no lo heredado al empezar: se puede pulsar mientras se conecta (ver `request`).
    if (this.session?.muted || this.session?.deafened) this.pushSignal();
    // Con push-to-talk el micrófono no se abre al entrar: se abre al pulsar el atajo (nada sale sin pulsarlo).
    else if (this.pttActive) void this.enqueue(() => this.syncMicrophone());
    // Ya se sabe que no hay permiso o micrófono: no se vuelve a pedir.
    else if (unavailable) this.enterListenOnly(micErrorText(unavailable));
    // Por la cola: el SDK no silencia una publicación en curso si se le pide a la vez (y no da error).
    else await this.enqueue(() => this.enableMicrophone(room, generation));
    // Se suelta después de abrir el micrófono de la llamada (así no se vuelve a preguntar) y antes de `finishJoin`,
    // que permite a la supresión de ruido reabrirlo.
    if (generation === this.generation) this.dropProbe();
    await this.finishJoin(room, generation);
  }

  private async finishJoin(room: Room, generation: number): Promise<void> {
    try {
      await this.applySavedDevices(room, generation);
    } finally {
      if (generation === this.generation) this.devicesApplied.resolve();
    }
    await this.refreshDevices(room, generation);
  }

  /** Salida pedida por el usuario (o por el ciclo de vida de la aplicación): no deja sesión. Se resuelve al cerrar la sala. */
  leave(): Promise<void> {
    this.intent = null;
    this.reset();
    this.password = null;
    this.set(null);
    return this.closeRoom();
  }

  /** La sesión termina por algo ajeno al usuario (pierde el servidor o el canal): queda el aviso. */
  terminate(reason: string): void {
    const session = this.session;
    if (!session || (session.status === "disconnected" && !session.canRetry)) return;
    this.reset();
    this.password = null;
    void this.closeRoom();
    this.patch({ status: "disconnected", error: reason, notice: null, canRetry: false, speaking: [], audioBlocked: false, encryption: NO_ENCRYPTION, transmitting: false, noiseFilter: "off", ...NO_SCREEN });
  }

  /** ¿Hay una contraseña en memoria para este canal? (Para no volver a pedirla al reintentar en la misma pestaña.) */
  hasPassword(channelId: string): boolean {
    return this.password?.channelId === channelId;
  }

  /**
   * Un administrador cambió el cifrado del canal de la sesión. El servidor cierra la sala (todos tienen que volver a entrar
   * con el modo correcto): se cierra ya aquí, sin esperar al evento de LiveKit, y el reintento usa el modo nuevo.
   */
  updateChannelMode(channelId: string, e2ee: boolean): void {
    const session = this.session;
    if (!session || session.channelId !== channelId || session.e2ee === e2ee) return;
    this.reset();
    this.password = null;
    void this.closeRoom();
    this.patch({
      status: "disconnected", e2ee, error: E2EE_MODE_CHANGED_TEXT, notice: null, canRetry: true, speaking: [], audioBlocked: false,
      encryption: NO_ENCRYPTION, noiseFilter: "off", ...NO_SCREEN,
    });
  }

  /** Mantiene al día los nombres mostrados si el canal o el servidor se renombran durante la llamada. */
  updateNames(names: { serverId: string; serverName?: string; channelId?: string; channelName?: string }): void {
    const s = this.session;
    if (!s || s.serverId !== names.serverId) return;
    const serverName = names.serverName ?? s.serverName;
    const channelName = names.channelId === s.channelId && names.channelName ? names.channelName : s.channelName;
    if (serverName !== s.serverName || channelName !== s.channelName) this.patch({ serverName, channelName });
  }

  retry(): void {
    const session = this.session;
    if (!session || session.status !== "disconnected" || !session.canRetry) return;
    const { serverId, serverName, channelId, channelName, e2ee } = session;
    void this.join({ serverId, serverName, channelId, channelName, e2ee });
  }

  /** Activa o desactiva el modo push-to-talk (ajuste de escritorio). Al activarlo se silencia; al desactivarlo vuelve a mandar el silencio normal. */
  setPushToTalk(enabled: boolean): void {
    if (this.pttActive === enabled) return;
    this.pttActive = enabled;
    this.pttHeld = false;
    this.patch({ pushToTalk: enabled, transmitting: false });
    void this.enqueue(() => this.syncMicrophone());
  }

  /** El atajo de push-to-talk se pulsa (true) o se suelta (false). */
  pushToTalk(pressed: boolean): void {
    if (!this.pttActive) return;
    this.pttHeld = pressed;
    void this.enqueue(() => this.syncMicrophone());
  }

  toggleMute(): void {
    if (this.session?.micBlocked) return;
    const wasListenOnly = this.session?.listenOnly;
    // Como en Discord: pulsar silenciar estando ensordecido quita las dos cosas.
    this.request(
      (w) => ({ muted: w.deafened ? false : !w.muted, deafened: false }),
      async (s) => {
        // Se pulsó antes de saberse que no hay micrófono: ya está silenciado, no se intenta abrir otra vez.
        if (s.micBlocked || (s.listenOnly && !wasListenOnly)) return;
        const muted = s.deafened ? false : !s.muted;
        const generation = this.generation;
        await this.applyLocal(muted, false);
        this.notifyMuteToggled(generation, muted);
      },
    );
  }

  /** Solo si lo pedido es lo que ha quedado, en la misma sesión y sin silencio de un moderador (ni a mitad del cambio). */
  private notifyMuteToggled(generation: number, muted: boolean): void {
    const s = this.session;
    if (generation !== this.generation || !s || s.status === "disconnected" || s.micBlocked || s.deafened || s.muted !== muted) return;
    for (const listener of [...this.muteListeners]) {
      try {
        listener(muted);
      } catch {
        // Un aviso que falla no afecta al micrófono ni al resto.
      }
    }
  }

  toggleDeafen(): void {
    this.request(
      (w) => ({ muted: w.muted, deafened: !w.deafened }),
      async (s) => {
        const generation = this.generation;
        const deafened = !s.deafened;
        await this.applyLocal(s.muted, deafened);
        this.notifyDeafenToggled(generation, deafened);
      },
    );
  }

  /** Solo si lo pedido es lo que ha quedado y en la misma sesión; el micrófono (silenciado, bloqueado o sin abrir) no lo impide. */
  private notifyDeafenToggled(generation: number, deafened: boolean): void {
    const s = this.session;
    if (generation !== this.generation || !s || s.status === "disconnected" || s.deafened !== deafened) return;
    for (const listener of [...this.deafenListeners]) {
      try {
        listener(deafened);
      } catch {
        // Un aviso que falla no afecta al ensordecido ni al resto.
      }
    }
  }

  /** Anota la intención al pulsar y la aplica en su turno. */
  private request(
    next: (wanted: { muted: boolean; deafened: boolean }) => { muted: boolean; deafened: boolean },
    apply: (session: VoiceSession) => Promise<void>,
  ): void {
    const current = this.session;
    if (!current || current.status === "disconnected") return;
    // Al entrar aún no hay nada publicado (la sonda del permiso nunca se publica): lo pulsado (p. ej. desde la bandeja) ya
    // es verdad, y `join` lo aplica y lo avisa a la API al quedar dentro.
    if (current.status === "connecting") {
      const pressed = next(current);
      this.setRemoteMuted(pressed.deafened);
      this.patch(pressed);
      return;
    }
    if (!this.room) return;
    const target = next(this.intent ?? current);
    this.intent = target;
    // Mientras se abre el micrófono (p. ej. diálogo de permiso) la cola espera: el audio remoto se corta o vuelve ya.
    if (this.openingRoom === this.room) this.setRemoteMuted(target.deafened);
    const generation = this.generation;
    void this.enqueue(async () => {
      try {
        const s = this.session;
        if (s && s.status !== "disconnected" && this.room) await apply(s);
      } finally {
        // Aplicada (o deshecha porque falló): vuelve a mandar lo que se muestra. Si la sala cambió, la recoge `join`.
        if (generation === this.generation && this.intent === target) this.intent = null;
      }
    });
  }

  /** Empieza o termina de compartir pantalla. No usa la cola del micrófono: el diálogo del navegador puede tardar. */
  async toggleScreenShare(): Promise<void> {
    const room = this.room;
    const session = this.session;
    if (!room || !session || session.status !== "connected" || this.screenBusy) return;
    if (!session.screenAllowed && !session.screenSharing) return;
    const generation = this.generation;
    this.screenBusy = true;
    try {
      if (session.screenSharing) {
        await this.stopLocalScreen(room);
        if (this.room === room) this.syncStreams(room);
        return;
      }
      // En un canal e2ee no se captura ni se publica nada si el cifrado no está activo.
      if (!this.mayPublish(room)) {
        this.patch({ screenNotice: E2EE_NOT_ENCRYPTED_TEXT });
        return;
      }
      this.patch({ screenPending: true, screenNotice: null });
      await room.localParticipant.setScreenShareEnabled(true, SCREEN_CAPTURE, SCREEN_PUBLISH);
      if (generation !== this.generation || this.room !== room) {
        // Mientras se elegía la pantalla el usuario salió de la sala: la captura no debe seguir encendida.
        await this.stopLocalScreen(room);
        return;
      }
      this.syncStreams(room);
      const noAudio = !room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
      if (noAudio) this.patch({ screenNotice: SCREEN_NO_AUDIO_TEXT });
    } catch (error) {
      await this.stopLocalScreen(room);
      if (generation !== this.generation || this.room !== room) return;
      this.syncStreams(room);
      // Cerrar el diálogo del navegador no es un error; lo demás, un aviso discreto.
      if (!isScreenShareCancel(error)) this.patch({ screenNotice: SCREEN_FAILED_TEXT });
    } finally {
      this.screenBusy = false;
      if (this.room === room) this.patch({ screenPending: false });
    }
  }

  /** Abre la vista de transmisiones: se miran todas las disponibles, sin cambiar lo que se escucha. */
  openStage(): void {
    const session = this.session;
    if (!session || session.status === "disconnected" || session.stageOpen) return;
    this.dismissed.clear();
    this.patch({ stageOpen: true });
    if (this.room) this.syncStreams(this.room);
  }

  /**
   * La vista de transmisiones está en pantalla. Devuelve la función que avisa de que ya no lo está (otro servidor, ajustes…):
   * entonces se sueltan los vídeos, como al volver al chat, pero la vista sigue elegida.
   */
  attachStage = (): (() => void) => {
    this.stages++;
    if (this.stages === 1 && this.room) this.syncStreams(this.room);
    return () => {
      this.stages--;
      // En diferido: StrictMode (o un remontaje) la vuelve a montar al momento y entonces no se suelta nada.
      queueMicrotask(() => {
        if (this.stages === 0 && this.session?.stageOpen) this.releaseUnheard();
      });
    };
  };

  /** Vuelta al chat: solo se sigue mirando la que se escucha, para no descargar vídeo que nadie ve. */
  closeStage(): void {
    const session = this.session;
    if (!session?.stageOpen) return;
    this.patch({ stageOpen: false });
    this.releaseUnheard();
  }

  /** Deja de mirar todo menos lo que se escucha y olvida lo cerrado a mano y el «Ver» pendiente. */
  private releaseUnheard(): void {
    const session = this.session;
    if (!session) return;
    this.pendingWatch = null;
    this.dismissed.clear();
    const heard = session.streams.find((s) => s.userId === session.listening && s.audio);
    this.select(heard ? [heard.userId] : NO_WATCHING, heard?.userId ?? null);
  }

  /** Añade una transmisión a las que se miran y le da el audio de pantalla (ver `chooseAudio`). */
  watch(userId: string): void {
    const session = this.session;
    if (!session?.streams.some((s) => s.userId === userId)) return;
    this.pendingWatch = null;
    this.dismissed.delete(this.shares.get(userId));
    const watching = session.watching.includes(userId) ? session.watching : [...session.watching, userId];
    const listening = this.chooseAudio(session.listening, userId, session.streams);
    if (watching !== session.watching || listening !== session.listening) this.select(watching, listening);
  }

  /** Deja de mirar una transmisión; las demás siguen igual. */
  unwatch(userId: string): void {
    this.pendingWatch = null;
    if (this.shares.has(userId)) this.dismissed.add(this.shares.get(userId));
    const session = this.session;
    if (session?.watching.includes(userId)) this.select(session.watching.filter((id) => id !== userId), session.listening);
  }

  /** Mira todas las transmisiones disponibles de la sala (la vista previa propia incluida). No cambia lo que se escucha. */
  watchAll(): void {
    this.pendingWatch = null;
    this.dismissed.clear();
    const session = this.session;
    if (!session) return;
    const added = session.streams.map((s) => s.userId).filter((id) => !session.watching.includes(id));
    if (added.length > 0) this.select([...session.watching, ...added], session.listening);
  }

  unwatchAll(): void {
    this.pendingWatch = null;
    for (const stream of this.session?.streams ?? []) this.dismissed.add(this.shares.get(stream.userId));
    if (this.session?.watching.length) this.select(NO_WATCHING, null);
  }

  /** Escucha una de las transmisiones miradas (nunca la propia), o ninguna con null. Solo suena una. */
  listen(userId: string | null): void {
    this.pendingWatch = null;
    const session = this.session;
    if (!session || session.listening === userId) return;
    if (userId !== null && (!session.watching.includes(userId) || session.streams.some((s) => s.userId === userId && s.local))) return;
    this.select(session.watching, userId);
  }

  /** La interfaz pinta la transmisión en este <video>. Devuelve la función que lo suelta. */
  attachVideo = (userId: string, element: HTMLVideoElement): (() => void) => {
    this.sinks.set(userId, element);
    this.bindVideo(userId, element);
    return () => {
      if (this.sinks.get(userId) === element) this.sinks.delete(userId);
      this.videoFor(userId)?.detach(element);
      element.srcObject = null;
    };
  };

  async startAudio(): Promise<void> {
    const room = this.room;
    if (!room) return;
    try {
      await room.startAudio();
    } catch {
      // Se reflejará en audioBlocked.
    }
    if (this.room === room) this.patch({ audioBlocked: !room.canPlaybackAudio });
  }

  async setDevice(kind: DeviceKind, deviceId: string): Promise<void> {
    const room = this.room;
    if (!room) return;
    try {
      if (!(await room.switchActiveDevice(kind, deviceId, true))) throw new Error("rechazado");
      saveDevice(kind, deviceId);
      this.patch(kind === "audioinput" ? { inputId: deviceId } : { outputId: deviceId });
    } catch {
      if (this.room === room) this.patch({ notice: "No se pudo usar ese dispositivo. Se mantiene el anterior." });
    }
  }

  // ---- interno ----

  private select(watching: readonly string[], listening: string | null): void {
    const room = this.room;
    if (!room || !this.session || this.session.status === "disconnected") return;
    this.patch({ watching, listening: listening && watching.includes(listening) ? listening : null });
    this.syncSubscriptions(room);
    this.syncStreams(room);
  }

  /**
   * Quién suena al abrir `userId` con «Ver»: ella, salvo que no comparta audio y ya se esté escuchando otra. Sin ninguna
   * con sonido queda elegida aunque aún no lo publique, para que suene si su pista llega un instante después.
   */
  private chooseAudio(current: string | null, userId: string, streams: readonly ScreenStream[]): string | null {
    const stream = streams.find((s) => s.userId === userId);
    if (!stream || stream.local) return current;
    return stream.audio || !streams.some((s) => s.userId === current && s.audio) ? userId : current;
  }

  private set(next: VoiceSession | null): void {
    this.session = next;
    for (const listener of [...this.listeners]) listener();
  }

  private patch(changes: Partial<VoiceSession>): void {
    if (this.session) this.set({ ...this.session, ...changes });
  }

  /** Invalida lo que haya en vuelo (entradas, avisos de estado) y devuelve la nueva generación. */
  private reset(): number {
    this.dropProbe();
    this.desired = null;
    this.deaf = false;
    this.pttHeld = false;
    this.dropNoiseState();
    this.devicesApplied.resolve();
    this.devicesApplied = deferred();
    this.dismissed.clear();
    // Una apertura colgada de la sala anterior no debe retener las operaciones de la siguiente.
    this.queue = Promise.resolve();
    return ++this.generation;
  }

  private dropProbe(): void {
    this.probe?.stop();
    this.probe = null;
  }

  private fail(error: string, canRetry = true): void {
    this.dropProbe();
    this.patch({ status: "disconnected", error, notice: null, canRetry, speaking: [], audioBlocked: false, encryption: NO_ENCRYPTION, transmitting: false, noiseFilter: "off", ...NO_SCREEN });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const generation = this.generation;
    // Lo pedido para una sesión anterior no se aplica a la nueva.
    this.queue = this.queue.then(() => (generation === this.generation ? task() : undefined)).catch(() => undefined);
    return this.queue;
  }

  /** `setMicrophoneEnabled` comprobado: si al silenciar sigue emitiendo, se reintenta y, si no hay manera, falla. */
  private async setMicrophone(room: Room, on: boolean): Promise<void> {
    const me = room.localParticipant;
    await me.setMicrophoneEnabled(on);
    if (on || !me.isMicrophoneEnabled) return;
    await me.setMicrophoneEnabled(false);
    if (me.isMicrophoneEnabled) throw new Error("el micrófono sigue activo");
  }

  private stopMicrophoneCapture(room: Room): void {
    room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack.stop();
  }

  private async closeRoom(): Promise<void> {
    const room = this.room;
    this.room = null;
    this.audio.clear();
    this.container?.replaceChildren();
    for (const element of this.sinks.values()) element.srcObject = null;
    this.videoTracks.clear();
    this.decryptFailures.clear();
    const kit = this.kit;
    this.kit = null;
    if (!room) {
      disposeKit(kit);
      return;
    }
    // La captura de pantalla se corta de forma explícita (que se apague el indicador del navegador) antes de cerrar la sala.
    this.stopLocalTracks(room);
    room.removeAllListeners();
    await room.disconnect().catch(() => undefined);
    disposeKit(kit);
  }

  private ensureContainer(): HTMLElement {
    if (!this.container) {
      const element = document.createElement("div");
      element.hidden = true;
      element.dataset.voiceAudio = "";
      document.body.appendChild(element);
      this.container = element;
    }
    return this.container;
  }

  private wire(room: Room): void {
    const live = () => this.room === room;
    room
      .on(RoomEvent.Reconnecting, () => {
        if (!live()) return;
        this.patch({ status: "reconnecting" });
        // Sin conexión estable no se transmite: se suelta el atajo y el micrófono se silencia.
        if (this.pttActive && this.pttHeld) this.pushToTalk(false);
      })
      .on(RoomEvent.Reconnected, () => {
        if (live()) this.patch({ status: "connected", audioBlocked: !room.canPlaybackAudio });
      })
      .on(RoomEvent.Disconnected, (reason) => {
        if (!live()) return;
        // Caída definitiva (red, expulsión, sala borrada): no se reconecta en bucle, se informa y se ofrece volver a entrar.
        this.reset();
        void this.closeRoom();
        this.fail(disconnectText(reason));
      })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (!live()) return;
        if (this.session?.e2ee && !publication.isEncrypted) {
          // Segunda barrera: lo que llega sin cifrar en un canal e2ee ni se reproduce ni se pinta.
          publication.setSubscribed(false);
          this.syncEncryption(room);
          return;
        }
        // Una suscripción nueva al micrófono vuelve a evaluar si se le puede descifrar (si sigue mal, el error reaparece).
        if (track.kind === Track.Kind.Audio && publication.source === Track.Source.Microphone && this.decryptFailures.delete(participant.identity)) {
          this.syncEncryption(room);
        }
        if (track.kind === Track.Kind.Video) {
          if (publication.source !== Track.Source.ScreenShare) return;
          this.videoTracks.set(participant.identity, track);
          const sink = this.sinks.get(participant.identity);
          if (sink) track.attach(sink);
          this.syncStreams(room);
          return;
        }
        // Un audio de pantalla que llega tarde, cuando ya no se escucha a esa persona, no debe sonar.
        if (publication.source === Track.Source.ScreenShareAudio && this.session?.listening !== participant.identity) {
          publication.setSubscribed(false);
          return;
        }
        this.playAudio(track, publication, participant.identity);
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (track.kind === Track.Kind.Video) {
          track.detach();
          if (this.videoTracks.get(participant.identity) === track) this.videoTracks.delete(participant.identity);
          if (live()) this.syncStreams(room);
          return;
        }
        for (const element of track.detach()) element.remove();
        this.removeAudio(track, track.sid ?? publication.trackSid);
      })
      .on(RoomEvent.TrackPublished, () => {
        if (!live()) return;
        this.syncSubscriptions(room);
        this.syncStreams(room);
        this.syncEncryption(room);
      })
      .on(RoomEvent.TrackUnpublished, () => {
        if (live()) this.syncStreams(room);
      })
      .on(RoomEvent.ParticipantConnected, () => {
        if (!live()) return;
        this.syncSubscriptions(room);
        this.syncStreams(room);
        this.syncEncryption(room);
      })
      .on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
        if (!live()) return;
        this.videoTracks.delete(participant.identity);
        this.decryptFailures.delete(participant.identity);
        this.syncStreams(room);
        this.syncEncryption(room);
      })
      .on(RoomEvent.LocalTrackPublished, (publication: LocalTrackPublication) => {
        if (!live()) return;
        this.syncStreams(room);
        this.syncEncryption(room);
        this.enforceEncrypted(room, publication);
        if (publication.source === Track.Source.Microphone) this.enqueueNoise(room);
      })
      .on(RoomEvent.TrackUnmuted, (publication: { source: Track.Source }, participant: Participant) => {
        // Al reactivar el micrófono se aplica lo que quedó aplazado por estar silenciado (la supresión nativa).
        if (live() && participant === room.localParticipant && publication.source === Track.Source.Microphone) this.enqueueNoise(room);
      })
      .on(RoomEvent.ParticipantEncryptionStatusChanged, () => {
        if (!live()) return;
        this.syncEncryption(room);
        // Qué audio de pantalla se puede pedir (y ofrecer) depende de si la pista va cifrada.
        this.syncSubscriptions(room);
        this.syncStreams(room);
      })
      .on(RoomEvent.EncryptionError, (error: Error, participant?: Participant) => {
        if (!live() || !this.session?.e2ee) return;
        // El mensaje del SDK no lleva la contraseña, pero tampoco se escribe en la consola: solo se marca a quién no se descifra.
        const who = participant?.identity ?? (error as { participantIdentity?: string }).participantIdentity;
        if (!who || who === room.localParticipant.identity || !isKeyError(error)) return;
        this.decryptFailures.add(who);
        this.syncEncryption(room);
      })
      .on(RoomEvent.ParticipantPermissionsChanged, (_previous: unknown, participant: Participant) => {
        if (live() && participant === room.localParticipant) this.syncPermissions(room);
      })
      .on(RoomEvent.LocalTrackUnpublished, (publication: LocalTrackPublication) => {
        if (!live()) return;
        // Dejar de compartir desde la barra del navegador: el SDK despublica el vídeo; se termina también el audio.
        if (publication.source === Track.Source.ScreenShare) {
          this.screenEndedAt = Date.now();
          // Si ya no hay permiso de pantalla, no fue el usuario: un moderador cortó la transmisión.
          if (!canPublishScreen(room.localParticipant.permissions)) this.patch({ screenAllowed: false, screenNotice: SCREEN_STOPPED_BY_MOD_TEXT });
          void this.stopLocalScreen(room).then(() => this.syncIfLive(room));
        }
        else if (publication.source === Track.Source.ScreenShareAudio) this.syncStreams(room);
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (live()) this.patch({ audioBlocked: !room.canPlaybackAudio });
      })
      .on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        if (live()) this.patch({ speaking: speakers.map((s) => s.identity) });
      })
      .on(RoomEvent.MediaDevicesChanged, () => {
        if (live()) void this.refreshDevices(room, this.generation);
      })
      .on(RoomEvent.MediaDevicesError, (error: Error, kind?: MediaDeviceKind) => {
        // El SDK también lo emite al fallar o cancelarse la captura de pantalla (sin `kind`).
        if (live() && kind === "audioinput") this.patch({ notice: micErrorText(error) });
      });
  }

  // ---- supresión de ruido ----

  private readonly onNoiseSettings = (): void => {
    const room = this.room;
    const { enabled, threshold } = this.noiseSettings.getSnapshot();
    // El umbral se aplica en marcha, sin esperar a la cola ni recrear el procesador.
    this.noise?.processor.setThreshold(threshold);
    if (enabled !== this.lastNoiseEnabled) {
      this.lastNoiseEnabled = enabled;
      // Apagar y encender es el reintento explícito tras un fallo.
      this.noiseFailed = false;
    }
    if (room) this.enqueueNoise(room);
  };

  private enqueueNoise(room: Room): void {
    const generation = this.generation;
    this.noiseQueue = this.noiseQueue.then(() => this.syncNoise(room, generation)).catch(() => undefined);
  }

  private micTrack(room: Room): LocalAudioTrack | null {
    const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
    return track ? (track as LocalAudioTrack) : null;
  }

  /** Lleva la pista del micrófono al estado que piden las preferencias (último valor deseado, sin importar cuántos cambios hubo). */
  private async syncNoise(room: Room, generation: number): Promise<void> {
    const alive = () => generation === this.generation && this.room === room && !!this.session;
    // No se reabre el micrófono antes de que se aplique el dispositivo guardado (acotado por si algo no llega a resolverlo).
    await Promise.race([this.devicesApplied.promise, wait(DEVICES_WAIT_MS)]);
    if (!alive()) return;
    await this.syncNoiseState(room, generation);
    const track = this.micTrack(room);
    if (alive() && track) await this.reconcileNative(track, room, generation);
  }

  private async syncNoiseState(room: Room, generation: number): Promise<void> {
    const alive = () => generation === this.generation && this.room === room && !!this.session;
    const enabled = this.noiseSettings.getSnapshot().enabled;
    const track = this.micTrack(room);
    // Una pista nueva (reconexión completa, republicación) ya perdió el procesador: el SDK lo destruyó con la anterior.
    if (this.noise && (this.noise.track !== track || (this.noise.connected && track?.getProcessor() !== this.noise.processor))) this.discardNoise();

    if (!enabled) {
      if (this.noise && track) await this.releaseNoise(track, room, generation);
      if (alive()) this.setNoiseFilter("off");
      return;
    }
    if (this.noiseFailed) {
      if (this.noise && track) await this.releaseNoise(track, room, generation);
      if (alive()) this.setNoiseFilter("fallback");
      return;
    }
    if (!track) {
      this.setNoiseFilter("pending");
      return;
    }
    if (this.noise) {
      if (this.noise.connected) this.setNoiseFilter("active");
      return;
    }
    this.setNoiseFilter("pending");
    await this.attachNoise(room, track, generation);
  }

  private async attachNoise(room: Room, track: LocalAudioTrack, generation: number): Promise<void> {
    const alive = () => generation === this.generation && this.room === room && !!this.session;
    const processor: NoiseSuppressionProcessor = this.createNoise({
      threshold: this.noiseSettings.getSnapshot().threshold,
      onFailure: () => this.onNoiseFailure(processor, room, generation),
      onLevel: (message) => {
        if (this.noise?.processor === processor) this.setLevel(message);
      },
    });
    this.noise = { processor, track, connected: false };
    try {
      await track.setProcessor(processor);
    } catch {
      void processor.destroy().catch(() => undefined);
      if (this.noise?.processor === processor) this.noise = null;
      if (alive()) {
        this.noiseFailed = true;
        this.setNoiseFilter("fallback");
      }
      return;
    }
    if (!alive() || this.noise?.processor !== processor) {
      void processor.destroy().catch(() => undefined);
      return;
    }
    this.noise.connected = true;
    // La supresión nativa solo se apaga cuando el procesador ya funciona (y no si ya falló mientras se esperaba).
    if (!this.noiseFailed && !(await this.reconcileNative(track, room, generation))) this.noiseFailed = true;
    if (!alive() || this.noise?.processor !== processor) return;
    if (this.noiseFailed) {
      await this.releaseNoise(track, room, generation);
      if (alive()) this.setNoiseFilter("fallback");
      return;
    }
    this.setNoiseFilter("active");
  }

  /** El procesador dejó de ser fiable (en el arranque o durante la llamada). Nunca se espera aquí: el SDK está dentro de `restart`. */
  private onNoiseFailure(processor: NoiseSuppressionProcessor, room: Room, generation: number): void {
    if (this.noise?.processor !== processor || generation !== this.generation || this.room !== room) return;
    this.noiseFailed = true;
    this.setNoiseFilter("fallback");
    this.enqueueNoise(room);
  }

  /** Quita el procesador y devuelve la supresión nativa (las cuatro opciones a la vez). */
  private async releaseNoise(track: LocalAudioTrack, room: Room, generation: number): Promise<void> {
    this.discardNoise();
    try {
      await track.stopProcessor();
    } catch {
      // La pista ya terminó.
    }
    if (generation !== this.generation || this.room !== room) return;
    await this.reconcileNative(track, room, generation);
  }

  /**
   * Lleva la captura al estado nativo que toca: apagada con RNNoise funcionando, encendida en cualquier otro caso. Cada
   * reapertura pasa un objeto nuevo con las cuatro opciones y el dispositivo actual de la pista (el SDK, si no lo recibe,
   * vuelve al predeterminado y muta el objeto). Con el micrófono silenciado no se reabre: la pista nueva podría emitir unos
   * milisegundos antes de aplicarse el silencio; se aplaza hasta reactivarlo (evento `TrackUnmuted`). Devuelve false si falla.
   */
  private async reconcileNative(track: LocalAudioTrack, room: Room, generation: number): Promise<boolean> {
    const enabled = this.noiseSettings.getSnapshot().enabled;
    const off = enabled && !this.noiseFailed && !!this.noise && this.noise.connected && this.noise.track === track;
    if ((this.nativeOff.get(track) ?? false) === off) return true;
    if (track.isMuted) return true;
    if (generation !== this.generation || this.room !== room) return true;
    try {
      await track.restartTrack(this.nativeConstraints(track, room, off, true));
      this.nativeOff.set(track, off);
      return true;
    } catch {
      // Si el micrófono elegido ya no existe, el SDK ya detuvo la pista: se reabre con el predeterminado en vez de quedar mudo.
    }
    try {
      await track.restartTrack(this.nativeConstraints(track, room, off, false));
      this.nativeOff.set(track, off);
      return true;
    } catch {
      return false;
    }
  }

  private nativeConstraints(track: LocalAudioTrack, room: Room, off: boolean, keepDevice: boolean): AudioCaptureOptions {
    const current = (track.constraints ?? {}) as Record<string, unknown>;
    const options: Record<string, unknown> = {
      ...current,
      noiseSuppression: !off,
      voiceIsolation: !off,
      echoCancellation: true,
      autoGainControl: true,
    };
    // El micrófono actual: el de la pista y, si no consta, el activo de la sala. Sin ninguno, no se fuerza otro.
    delete options.deviceId;
    if (!keepDevice) return options as AudioCaptureOptions;
    const known = current.deviceId ?? room.getActiveDevice("audioinput");
    if (typeof known === "string") options.deviceId = { exact: known };
    else if (known && typeof known === "object") options.deviceId = { ...(known as object) };
    return options as AudioCaptureOptions;
  }

  /** Olvida el procesador actual (destruyéndolo, idempotente) y el nivel que daba. */
  private discardNoise(): void {
    const current = this.noise;
    this.noise = null;
    if (current) void current.processor.destroy().catch(() => undefined);
    this.setLevel(NO_LEVEL);
  }

  /** Invalida la supresión de la sala que se deja (salida, cambio de canal, caída). */
  private dropNoiseState(): void {
    this.discardNoise();
    this.noiseFailed = false;
  }

  /** Solo notifica si el valor cambia: evita renders de más (push-to-talk, reactivar el micrófono, mover la sensibilidad). */
  private setNoiseFilter(noiseFilter: NoiseFilterState): void {
    if (this.session && this.session.noiseFilter !== noiseFilter) this.patch({ noiseFilter });
  }

  private setLevel(level: NoiseLevel): void {
    if (this.level === level) return;
    this.level = level;
    for (const listener of [...this.levelListeners]) listener();
  }

  /** En un canal e2ee solo se publica con el cifrado local activo; en uno normal siempre. */
  private mayPublish(room: Room): boolean {
    return !this.session?.e2ee || room.localParticipant.isE2EEEnabled === true;
  }

  /**
   * Segunda barrera: si en un canal e2ee una pista propia ya publicada no consta como cifrada, se retira de inmediato
   * (micrófono y pantalla) y se avisa.
   */
  private enforceEncrypted(room: Room, publication: LocalTrackPublication): void {
    if (!this.session?.e2ee || publication.isEncrypted) return;
    this.patch({ notice: E2EE_NOT_ENCRYPTED_TEXT, screenNotice: E2EE_NOT_ENCRYPTED_TEXT });
    void this.stopLocalScreen(room).then(() => this.syncIfLive(room));
    void this.enqueue(async () => {
      if (this.room !== room) return;
      try {
        await this.setMicrophone(room, false);
      } catch {
        // Si no se puede cortar, la sala se cierra: nada se queda emitiendo sin cifrar.
        void this.closeRoom();
        this.fail(E2EE_NOT_ENCRYPTED_TEXT);
      }
    });
  }

  /** Estado de cifrado de cada participante (solo con e2ee). */
  private syncEncryption(room: Room): void {
    const session = this.session;
    if (!session?.e2ee) return;
    const next: Record<string, EncryptionStatus> = {
      [room.localParticipant.identity]: room.localParticipant.isE2EEEnabled ? "encrypted" : "plain",
    };
    for (const p of room.remoteParticipants.values()) {
      const status = remoteStatus(p.trackPublications.values(), this.decryptFailures.has(p.identity));
      if (status) next[p.identity] = status;
    }
    const previous = session.encryption;
    const keys = Object.keys(next);
    if (keys.length === Object.keys(previous).length && keys.every((k) => previous[k] === next[k])) return;
    this.patch({ encryption: next });
  }

  /** Ajusta la interfaz a los permisos de publicación que LiveKit dio al participante local (silencio de servidor, pantalla cortada). */
  private syncPermissions(room: Room): void {
    const session = this.session;
    if (!session) return;
    const permissions = room.localParticipant.permissions;
    const mic = canPublishMic(permissions);
    const screen = canPublishScreen(permissions);

    if (!mic && !session.micBlocked) {
      // Queda silenciado y sin intentar publicar; lo que ve el resto lo marca ya `serverMuted`.
      this.patch({ micBlocked: true, muted: true, notice: SERVER_MUTED_TEXT });
      void this.enqueue(async () => {
        if (this.room !== room) return;
        try {
          await this.setMicrophone(room, false);
        } catch {
          // El servidor ya no admite su audio; además se corta la captura, por si la pista local siguiera viva.
          this.stopMicrophoneCapture(room);
        }
        this.pushSignal();
      });
    } else if (mic && session.micBlocked) {
      // Se queda silenciado: volver a hablar es decisión del usuario (el botón se habilita de nuevo).
      this.patch({ micBlocked: false, notice: session.notice === SERVER_MUTED_TEXT ? null : session.notice });
    }

    if (!screen && session.screenAllowed) {
      const sharing = session.screenSharing || !!room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
      const justEnded = Date.now() - this.screenEndedAt < SCREEN_REVOKE_WINDOW_MS;
      this.patch({ screenAllowed: false, ...(sharing || justEnded ? { screenNotice: SCREEN_STOPPED_BY_MOD_TEXT } : {}) });
      if (sharing) void this.stopLocalScreen(room).then(() => this.syncIfLive(room));
    } else if (screen && !session.screenAllowed) {
      this.patch({ screenAllowed: true, screenNotice: session.screenNotice === SCREEN_STOPPED_BY_MOD_TEXT ? null : session.screenNotice });
    }
  }

  private syncIfLive(room: Room): void {
    if (this.room === room) this.syncStreams(room);
  }

  /** Micrófonos y audio de pantalla: se reproducen en elementos ocultos (ensordecer los silencia todos). */
  private playAudio(track: RemoteTrack, publication: RemoteTrackPublication, identity: string): void {
    const key = track.sid ?? publication.trackSid;
    this.audio.get(key)?.remove();
    const element = track.attach();
    element.muted = this.deaf;
    element.dataset.participantId = identity;
    this.ensureContainer().appendChild(element);
    this.audio.set(key, element);
    this.attached.set(track, element);
  }

  /** Retira el elemento de una pista que se fue, sin tocar el de una pista nueva (puede tener el mismo sid). */
  private removeAudio(track: RemoteTrack, key: string): void {
    const element = this.attached.get(track);
    if (!element) return;
    this.attached.delete(track);
    if (this.audio.get(key) === element) this.audio.delete(key);
    if (![...this.audio.values()].includes(element)) element.remove();
  }

  /** Pide a LiveKit solo las pistas que tocan: micrófonos siempre; vídeo de las pantallas miradas; audio solo de la escuchada. */
  private syncSubscriptions(room: Room): void {
    const watching = this.session?.watching ?? NO_WATCHING;
    const listening = this.session?.listening ?? null;
    const e2ee = !!this.session?.e2ee;
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        // En un canal e2ee nunca se pide una pista que su publicador no marca como cifrada.
        const want = wantsSubscription(publication.source, watching.includes(participant.identity), participant.identity === listening) && (!e2ee || publication.isEncrypted);
        if (publication.isDesired === want) continue;
        publication.setSubscribed(want);
        if (!want) this.dropTrack(participant.identity, publication);
        // Silenciar y volver a escuchar muy seguido: el SDK puede conservar la pista y no volver a avisar.
        else if (publication.source === Track.Source.ScreenShareAudio && publication.track) {
          this.playAudio(publication.track as RemoteTrack, publication, participant.identity);
        }
      }
    }
  }

  /** Al dejar de pedir una pista se suelta ya, sin esperar a que el servidor lo confirme (el audio de pantalla deja de sonar). */
  private dropTrack(identity: string, publication: RemoteTrackPublication): void {
    const track = publication.track;
    if (publication.kind === Track.Kind.Video) {
      this.videoTracks.delete(identity);
      track?.detach();
      return;
    }
    const key = track?.sid ?? publication.trackSid;
    const element = this.audio.get(key);
    if (track && element) track.detach(element);
    // El SDK puede reutilizar ese elemento para otra pista: esta ya no lo reclama.
    if (track) this.attached.delete(track as RemoteTrack);
    element?.remove();
    this.audio.delete(key);
  }

  /** Recalcula las transmisiones de la sala a partir de las pistas publicadas. */
  private syncStreams(room: Room): void {
    const session = this.session;
    if (!session) return;
    const streams: ScreenStream[] = [];
    const me = room.localParticipant;
    this.shares.clear();
    const own = me.getTrackPublication(Track.Source.ScreenShare);
    if (own) {
      this.shares.set(me.identity, own.track ?? own.trackSid);
      streams.push({
        userId: me.identity, name: me.name || me.identity, local: true, live: true,
        audio: !!me.getTrackPublication(Track.Source.ScreenShareAudio),
      });
    }
    for (const p of room.remoteParticipants.values()) {
      const pub = p.getTrackPublication(Track.Source.ScreenShare);
      if (!pub) continue;
      const audio = p.getTrackPublication(Track.Source.ScreenShareAudio);
      this.shares.set(p.identity, pub.trackSid);
      streams.push({
        userId: p.identity, name: p.name || p.identity, local: false, live: !!pub.track,
        // Mismo criterio que syncSubscriptions: en un canal e2ee un audio sin cifrar nunca se pide.
        audio: !!audio && (!session.e2ee || audio.isEncrypted),
      });
    }
    let watching = session.watching;
    // «Ver» pedido antes de entrar: se abre cuando la transmisión aparece.
    let listening = session.listening;
    const pending = this.pendingWatch;
    if (pending && streams.some((s) => s.userId === pending)) {
      if (!watching.includes(pending)) watching = [...watching, pending];
      listening = this.chooseAudio(listening, pending, streams);
      this.pendingWatch = null;
    }
    // Las que se miraban y terminaron dejan de mirarse (y se suelta su vídeo). Sin cambios se conserva el mismo array.
    const available = (id: string) => streams.some((s) => s.userId === id);
    if (!watching.every(available)) watching = watching.filter(available);
    // Con la vista abierta y en pantalla se miran solas, sin tocar lo que se escucha ni el «Ver» pendiente.
    if (session.stageOpen && this.stages > 0) {
      const added = streams.map((s) => s.userId).filter((id) => !watching.includes(id) && !this.dismissed.has(this.shares.get(id)));
      if (added.length > 0) watching = [...watching, ...added];
    }
    // Si la que sonaba ya no se mira, no se elige otra sola.
    if (listening && !watching.includes(listening)) listening = null;
    const changed = watching !== session.watching || listening !== session.listening;
    this.patch({ streams, watching, listening, screenSharing: streams.some((s) => s.local) });
    if (changed) this.syncSubscriptions(room);
  }

  private videoFor(userId: string): { attach: (el: HTMLVideoElement) => unknown; detach: (el?: HTMLVideoElement) => unknown } | undefined {
    const room = this.room;
    if (room && userId === room.localParticipant.identity) return room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track;
    return this.videoTracks.get(userId);
  }

  private bindVideo(userId: string, element: HTMLVideoElement): void {
    this.videoFor(userId)?.attach(element);
  }

  /** Corta la captura propia: vídeo y audio de pantalla. Idempotente. */
  private async stopLocalScreen(room: Room): Promise<void> {
    this.stopLocalTracks(room);
    try {
      await room.localParticipant.setScreenShareEnabled(false);
    } catch {
      // La sala ya se cerró: la captura está parada igualmente.
    }
  }

  private stopLocalTracks(room: Room): void {
    for (const source of [Track.Source.ScreenShare, Track.Source.ScreenShareAudio]) {
      room.localParticipant.getTrackPublication(source)?.track?.mediaStreamTrack.stop();
    }
  }

  private setRemoteMuted(deafened: boolean): void {
    this.deaf = deafened;
    for (const element of this.audio.values()) element.muted = deafened;
  }

  /** ¿Debe estar abierto el micrófono? Con push-to-talk, solo con el atajo pulsado, conectado y pudiendo publicar. */
  private micShouldBeOpen(room: Room, s: VoiceSession): boolean {
    const base = !s.muted && !s.deafened && !s.micBlocked && !s.listenOnly && this.mayPublish(room);
    return this.pttActive ? base && this.pttHeld && s.status === "connected" : base;
  }

  /** Lleva el micrófono al estado que toca según push-to-talk. No avisa a la API: con el atajo no se parpadea el silencio ajeno. */
  private async syncMicrophone(): Promise<void> {
    const room = this.room;
    const s = this.session;
    if (!room || !s || s.status === "disconnected" || s.status === "connecting") return;
    const generation = this.generation;
    const open = this.micShouldBeOpen(room, s);
    if (room.localParticipant.isMicrophoneEnabled !== open) {
      try {
        await this.setMicrophone(room, open);
      } catch (error) {
        if (generation !== this.generation || this.room !== room) return;
        if (open) {
          // Sin micrófono (permiso denegado o ausente): como al entrar, solo escuchando y anunciado como silenciado.
          this.patch({ listenOnly: true, muted: true, notice: micErrorText(error), transmitting: false });
          this.pushSignal();
          return;
        }
        if (room.localParticipant.isMicrophoneEnabled) {
          this.patch({ notice: "No se pudo silenciar el micrófono: sigue activo. Desconéctate si necesitas dejar de transmitir." });
          return;
        }
      }
    }
    if (generation !== this.generation || this.room !== room) return;
    this.patch({ transmitting: this.pttActive && room.localParticipant.isMicrophoneEnabled === true });
  }

  private async enableMicrophone(room: Room, generation: number): Promise<void> {
    if (!this.mayPublish(room)) return this.enterListenOnly(E2EE_NOT_ENCRYPTED_TEXT);
    // La sesión pudo cambiar antes de llegar el turno (bandeja, push-to-talk).
    const s = this.session;
    if (!s || s.muted || s.deafened || s.micBlocked) return;
    if (this.pttActive) return this.syncMicrophone();
    this.openingRoom = room;
    try {
      await this.setMicrophone(room, true);
      // Se salió o se cambió de sala mientras se abría: la captura no debe quedar viva.
      if (generation !== this.generation) this.stopMicrophoneCapture(room);
    } catch (error) {
      if (generation !== this.generation) return;
      this.enterListenOnly(micErrorText(error));
    } finally {
      if (this.openingRoom === room) this.openingRoom = null;
    }
  }

  /** Decisión: sin micrófono se entra igualmente, solo escuchando, y se avisa a los demás de que estás silenciado. */
  private enterListenOnly(notice: string): void {
    this.patch({ listenOnly: true, muted: true, notice });
    this.pushSignal();
  }

  /** Cambia el silencio y el ensordecido: primero la pista local (manda), después la señal visible para los demás. */
  private async applyLocal(muted: boolean, deafened: boolean): Promise<void> {
    const room = this.room;
    const generation = this.generation;
    const previous = this.session;
    if (!room || !previous) return;
    if (previous.micBlocked) muted = true;
    // Con e2ee sin cifrado activo no se abre el micrófono: se queda en silencio.
    let notice: string | null = previous.notice;
    if (!muted && !deafened && !this.mayPublish(room)) {
      notice = E2EE_NOT_ENCRYPTED_TEXT;
      muted = true;
    }
    const wantsMic = !muted && !deafened;
    // Con push-to-talk el micrófono solo se abre mientras se mantiene el atajo.
    const micOn = wantsMic && (!this.pttActive || this.pttHeld);
    let listenOnly = previous.listenOnly;
    // Ensordecer es inmediato: el audio remoto se corta antes de esperar al micrófono.
    this.setRemoteMuted(deafened);
    if (deafened !== previous.deafened) this.patch({ deafened });
    try {
      await this.setMicrophone(room, micOn);
      if (wantsMic) {
        listenOnly = false;
        notice = null;
      }
    } catch (error) {
      if (generation !== this.generation) return;
      if (micOn) {
        // No se pudo (re)abrir el micrófono: se queda en silencio y solo escuchando.
        listenOnly = true;
        muted = true;
        notice = micErrorText(error);
      } else if (room.localParticipant.isMicrophoneEnabled) {
        // No se pudo cortar la pista y sigue emitiendo: no se anuncia un silencio que no es verdad
        // (la API trata ensordecer como silenciar), así que se deshace el cambio entero.
        muted = false;
        deafened = false;
        this.setRemoteMuted(false);
        notice = "No se pudo silenciar el micrófono: sigue activo. Desconéctate si necesitas dejar de transmitir.";
      }
    }
    if (generation !== this.generation) return;
    this.patch({ muted, deafened, listenOnly, notice, transmitting: this.pttActive && room.localParticipant.isMicrophoneEnabled === true });
    this.pushSignal();
  }

  /**
   * Avisa a la API del estado visible. Solo manda el último valor deseado; si la API aún no sabe que
   * estamos en la sala (el webhook puede tardar: 409) o hay límite (429), reintenta con espera.
   */
  private pushSignal(): void {
    const s = this.session;
    if (!s) return;
    this.desired = { selfMute: s.muted || s.deafened, selfDeaf: s.deafened };
    if (!this.sending) void this.flushSignal();
  }

  private async flushSignal(): Promise<void> {
    this.sending = true;
    const generation = this.generation;
    let attempts = 0;
    try {
      while (this.desired && generation === this.generation) {
        const want = this.desired;
        const serverId = this.session?.serverId;
        if (!serverId || this.session?.status === "disconnected") return;
        try {
          await this.api.setMine(serverId, want.selfMute, want.selfDeaf);
          attempts = 0;
          if (this.desired === want) {
            this.desired = null;
            if (generation === this.generation && this.session?.notice === SIGNAL_FAILED_TEXT) this.patch({ notice: null });
          }
        } catch (error) {
          attempts++;
          if (attempts >= SIGNAL_MAX_ATTEMPTS) {
            if (generation === this.generation) this.patch({ notice: SIGNAL_FAILED_TEXT });
            this.desired = null;
            return;
          }
          const status = error instanceof ApiError ? error.status : 0;
          await wait(status === 429 ? 5000 : status === 409 ? Math.min(500 * attempts, 2000) : 1500);
        }
      }
    } finally {
      this.sending = false;
      // Si la sesión cambió mientras esperaba, el aviso de la nueva sesión no tuvo quién lo enviara.
      if (this.desired && generation !== this.generation) void this.flushSignal();
    }
  }

  private async applySavedDevices(room: Room, generation: number): Promise<void> {
    const kinds: DeviceKind[] = supportsOutputSelection() ? ["audioinput", "audiooutput"] : ["audioinput"];
    for (const kind of kinds) {
      const saved = loadDevice(kind);
      if (!saved || generation !== this.generation) continue;
      try {
        if (!(await room.switchActiveDevice(kind, saved, true))) saveDevice(kind, null);
      } catch {
        // El dispositivo recordado ya no existe: se vuelve al predeterminado.
        saveDevice(kind, null);
      }
    }
  }

  private async refreshDevices(room: Room, generation: number): Promise<void> {
    try {
      const [ins, outs] = await Promise.all([
        Room.getLocalDevices("audioinput", false),
        supportsOutputSelection() ? Room.getLocalDevices("audiooutput", false) : Promise.resolve([]),
      ]);
      if (generation !== this.generation || this.room !== room) return;
      const options = (list: MediaDeviceInfo[], fallback: string): DeviceOption[] =>
        list.filter((d) => d.deviceId).map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${fallback} ${i + 1}` }));
      this.patch({
        inputs: options(ins, "Micrófono"),
        outputs: options(outs, "Altavoz"),
        inputId: room.getActiveDevice("audioinput") ?? "",
        outputId: room.getActiveDevice("audiooutput") ?? "",
      });
    } catch {
      // Sin lista de dispositivos: el panel solo muestra los controles básicos.
    }
  }
}
