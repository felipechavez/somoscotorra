import { soundsApi } from "../../api/client";
import { safeHttpUrl } from "../../chat/content";
import { PlaybackStore, type Playback } from "./playback";
import { SAMPLE_RATE } from "./wav";

/** Como mucho suenan a la vez: el siguiente corta el más antiguo. */
export const MAX_PLAYING = 4;
/** Si el sonido tarda más que esto en estar listo, ya no viene a cuento: se guarda y no suena. */
export const LATE_MS = 3_000;
/** Tope de la descarga del audio. */
export const DOWNLOAD_TIMEOUT_MS = 15_000;
/** Espera a que el navegador deje arrancar el audio o cambie de salida: ninguna de las dos promesas tiene por qué resolverse. */
export const DEVICE_TIMEOUT_MS = 500;

export interface PlayerDeps {
  /** URL prefirmada del audio de un sonido. */
  audioUrl: (serverId: string, soundId: string) => Promise<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Un contexto de Web Audio nuevo, o null si el navegador no tiene. */
  createContext: () => AudioContext | null;
  now: () => number;
}

const DEFAULT_DEPS: PlayerDeps = {
  audioUrl: async (serverId, soundId) => (await soundsApi.audio(serverId, soundId)).url,
  fetch: (url, init) => fetch(url, init),
  createContext: () => (typeof AudioContext === "undefined" ? null : new AudioContext()),
  now: () => performance.now(),
};

/** La escucha previa en curso; sin `source` mientras arranca. */
interface Preview {
  source: AudioBufferSourceNode | null;
  done: (played: boolean) => void;
}

type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };

/** Espera a `promise` como mucho `ms`, sin dejar el temporizador pendiente y sin lanzar. */
async function settle(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    promise.then(() => undefined, () => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * Sonidos del panel en una llamada: descarga (una vez por sonido), los guarda en memoria y los reproduce con Web Audio,
 * no con `<audio>`, que la CSP bloquearía. Ningún fallo se propaga: los sonidos nunca afectan a la llamada.
 * No escribe la URL del audio en la consola.
 */
export class SoundPlayer {
  private context: SinkContext | null = null;
  private gain: GainNode | null = null;
  private volume = 50;
  private output = "";
  private appliedOutput = "";
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly loading = new Map<string, Promise<AudioBuffer | null>>();
  private readonly downloads = new Set<AbortController>();
  private readonly playing: { source: AudioBufferSourceNode; playback: Playback }[] = [];
  private started = 0;
  /** Lo que suena ahora, para quien quiera pintarlo. La escucha del alta no cuenta. */
  readonly playback = new PlaybackStore();
  private previewing: Preview | null = null;
  /** Cambia con cada corte: lo que se pidió antes ya no suena. */
  private generation = 0;
  private closed = false;

  constructor(private readonly deps: PlayerDeps = DEFAULT_DEPS) {}

  /** De 0 a 100; afecta también a lo que ya está sonando. */
  setVolume(volume: number): void {
    this.volume = Math.min(100, Math.max(0, volume));
    if (this.gain) this.gain.gain.value = this.volume / 100;
  }

  /** Altavoz elegido en la llamada; vacío o `default`, el del sistema. */
  setOutput(deviceId: string): void {
    this.output = deviceId === "default" ? "" : deviceId;
    void this.applyOutput();
  }

  /**
   * Reproduce el sonido si, cuando esté listo, `allowed` sigue diciendo que sí, no ha habido un corte entretanto y no se
   * ha hecho tarde. Nunca lanza.
   */
  async play(serverId: string, soundId: string, allowed: () => boolean = () => true, userId?: string): Promise<void> {
    if (this.closed) return;
    const generation = this.generation;
    const started = this.deps.now();
    const current = () => !this.closed && generation === this.generation && this.deps.now() - started <= LATE_MS && allowed();
    try {
      const context = this.ensureContext();
      if (!context) return;
      const buffer = await this.load(context, serverId, soundId);
      if (!buffer || !current()) return;
      // Sin un gesto previo el navegador puede tener el audio suspendido: se intenta y, si sigue así, no se encola nada.
      if (context.state !== "running") await settle(context.resume(), DEVICE_TIMEOUT_MS);
      await this.applyOutput();
      if (context.state !== "running" || !current()) return;
      this.start(context, buffer, soundId, userId);
    } catch {
      // Sin soporte o con un fallo de audio: la llamada sigue igual.
    }
  }

  /**
   * Suena solo aquí lo que se le pasa (mono a 48 000 Hz), por la misma ganancia y el mismo altavoz, sin contar entre los
   * sonidos de la llamada. Solo hay una escucha: la anterior se corta. Hay que llamarlo dentro de un gesto del usuario.
   * Se resuelve al terminar o al cortarla; `false` si no pudo sonar. Nunca lanza.
   */
  preview(samples: Float32Array<ArrayBuffer>): Promise<boolean> {
    this.stopPreview();
    if (this.closed) return Promise.resolve(false);
    return new Promise((done) => {
      const preview: Preview = { source: null, done };
      this.previewing = preview;
      void this.startPreview(preview, samples);
    });
  }

  stopPreview(): void {
    if (this.previewing) this.endPreview(this.previewing, true);
  }

  private async startPreview(preview: Preview, samples: Float32Array<ArrayBuffer>): Promise<void> {
    try {
      const context = this.ensureContext();
      if (context) {
        if (context.state !== "running") await settle(context.resume(), DEVICE_TIMEOUT_MS);
        await this.applyOutput();
        // Detenida mientras arrancaba: ya no suena.
        if (this.previewing !== preview) return;
        if (context.state === "running" && this.gain) {
          const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
          buffer.copyToChannel(samples, 0);
          const source = context.createBufferSource();
          preview.source = source;
          source.buffer = buffer;
          source.connect(this.gain);
          source.onended = () => this.endPreview(preview, true);
          source.start();
          return;
        }
      }
    } catch {
      // Sin soporte o con un fallo de audio: se avisa con `false`.
    }
    this.endPreview(preview, false);
  }

  private endPreview(preview: Preview, played: boolean): void {
    if (this.previewing !== preview) return;
    this.previewing = null;
    if (preview.source) this.silence(preview.source);
    preview.done(played);
  }

  /** Corta lo que suena (también la escucha) y abandona lo que se está descargando. Lo ya descargado se conserva. */
  stop(): void {
    this.stopPreview();
    this.generation++;
    for (const download of this.downloads) download.abort();
    this.downloads.clear();
    this.loading.clear();
    for (const { source } of this.playing.splice(0)) this.silence(source);
    this.publish();
  }

  /** Dentro de un gesto del usuario: deja sonar un audio que el navegador tenía suspendido. */
  resume(): void {
    try {
      if (this.context && this.context.state !== "running") void this.context.resume().catch(() => undefined);
    } catch {
      // Sin soporte: nada que reanudar.
    }
  }

  /** Fin de la llamada: corta todo, libera la memoria y cierra el contexto. Después no vuelve a sonar. */
  close(): void {
    if (this.closed) return;
    this.stop();
    this.closed = true;
    this.buffers.clear();
    this.gain?.disconnect();
    this.gain = null;
    const context = this.context;
    this.context = null;
    if (context) void Promise.resolve(context.close()).catch(() => undefined);
  }

  private ensureContext(): SinkContext | null {
    if (this.context) return this.context;
    const context = this.deps.createContext() as SinkContext | null;
    if (!context) return null;
    const gain = context.createGain();
    gain.gain.value = this.volume / 100;
    gain.connect(context.destination);
    this.context = context;
    this.gain = gain;
    this.appliedOutput = "";
    return context;
  }

  private async applyOutput(): Promise<void> {
    const context = this.context;
    const output = this.output;
    // Sin `setSinkId` (Firefox, Safari) suena por el altavoz del sistema.
    if (!context || typeof context.setSinkId !== "function" || output === this.appliedOutput) return;
    this.appliedOutput = output;
    try {
      await settle(context.setSinkId(output), DEVICE_TIMEOUT_MS);
    } catch {
      // Dispositivo no disponible: se queda el que hubiera.
    }
  }

  private load(context: AudioContext, serverId: string, soundId: string): Promise<AudioBuffer | null> {
    const cached = this.buffers.get(soundId);
    if (cached) return Promise.resolve(cached);
    const pending = this.loading.get(soundId);
    if (pending) return pending;
    const request = this.download(context, serverId, soundId).finally(() => {
      // Tras un corte puede haber ya otra descarga del mismo sonido: no se quita la ajena.
      if (this.loading.get(soundId) === request) this.loading.delete(soundId);
    });
    this.loading.set(soundId, request);
    return request;
  }

  private async download(context: AudioContext, serverId: string, soundId: string): Promise<AudioBuffer | null> {
    const generation = this.generation;
    const abort = new AbortController();
    this.downloads.add(abort);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const url = safeHttpUrl(await this.deps.audioUrl(serverId, soundId));
      if (!url || generation !== this.generation) return null;
      timer = setTimeout(() => abort.abort(), DOWNLOAD_TIMEOUT_MS);
      const response = await this.deps.fetch(url, { signal: abort.signal, credentials: "omit", referrerPolicy: "no-referrer" });
      if (!response.ok) return null;
      const bytes = await response.arrayBuffer();
      if (generation !== this.generation) return null;
      const buffer = await context.decodeAudioData(bytes);
      if (generation === this.generation) this.buffers.set(soundId, buffer);
      return buffer;
    } catch {
      return null; // No se recuerda el fallo: la próxima vez se vuelve a intentar.
    } finally {
      clearTimeout(timer);
      this.downloads.delete(abort);
    }
  }

  private start(context: AudioContext, buffer: AudioBuffer, soundId: string, userId: string | undefined): void {
    if (!this.gain) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    source.onended = () => {
      const index = this.playing.findIndex((p) => p.source === source);
      if (index >= 0) this.playing.splice(index, 1);
      source.disconnect();
      this.publish();
    };
    // Se apunta y se avisa solo de lo que ha arrancado: si `start` falla, no queda nada que quitar.
    source.start();
    this.playing.push({ source, playback: { id: ++this.started, soundId, userId, startedAt: this.deps.now(), durationMs: buffer.duration * 1000 } });
    while (this.playing.length > MAX_PLAYING) this.silence(this.playing.shift()!.source);
    this.publish();
  }

  private publish(): void {
    this.playback.set(this.playing.map(({ playback }) => playback));
  }

  private silence(source: AudioBufferSourceNode): void {
    source.onended = null;
    try {
      source.stop();
    } catch {
      // Ya había terminado.
    }
    source.disconnect();
  }
}
