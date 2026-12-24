import type { AudioProcessorOptions, Track, TrackProcessor } from "livekit-client";
import { GATE_PROCESSOR_NAME, type GateLevelMessage } from "./gate";

/** Frecuencia que supone RNNoise. */
export const NOISE_SAMPLE_RATE = 48_000;
/** Tiempo máximo de `init` (contexto, descargas, compilación y prueba de arranque). */
export const INIT_TIMEOUT_MS = 5_000;
/** Tiempo que un contexto suspendido puede tardar en reanudarse antes de darlo por fallido. */
export const SUSPEND_GRACE_MS = 1_000;
/** Tope de `resume()` en `restart`: nunca debe quedar colgado. */
export const RESUME_TIMEOUT_MS = 1_000;
const PROBE_INTERVAL_MS = 50;
const PROBE_TIMEOUT_MS = 2_000;

export type NoiseFailure =
  | "unsupported"
  | "load"
  | "compile"
  | "worklet"
  | "context"
  | "silent"
  | "timeout"
  | "processor"
  | "restart";

/** Error de arranque con una causa clasificada; el mensaje no lleva datos del usuario. */
export class NoiseSuppressionError extends Error {
  constructor(readonly reason: NoiseFailure) {
    super(`noise-suppression:${reason}`);
    this.name = "NoiseSuppressionError";
  }
}

/** Nodo de RNNoise: un `AudioWorkletNode` con `destroy()`. */
export type RnnoiseNode = AudioWorkletNode & { destroy(): void };

export type NoiseAssets = {
  rnnoiseWorkletUrl: string;
  gateWorkletUrl: string;
  wasmBinary: ArrayBuffer;
};

/** Todo lo que toca el navegador o la librería, inyectable para probar sin audio real. */
export type NoiseDeps = {
  supported(): boolean;
  createContext(): AudioContext;
  createStream(track: MediaStreamTrack): MediaStream;
  loadAssets(): Promise<NoiseAssets>;
  compile(binary: ArrayBuffer): Promise<unknown>;
  createRnnoise(context: AudioContext, wasmBinary: ArrayBuffer): RnnoiseNode;
  createGate(context: AudioContext, threshold: number): AudioWorkletNode;
};

export type NoiseProcessorOptions = {
  threshold: number;
  /** Se llama una sola vez cuando el procesador deja de ser fiable; quien lo usa encola `stopProcessor`. */
  onFailure: (reason: NoiseFailure) => void;
  /** Nivel de la puerta, unas 20 veces por segundo. */
  onLevel?: (message: GateLevelMessage) => void;
  deps?: NoiseDeps;
};

/** Dependencias reales; la librería y sus archivos se importan aquí, de forma diferida. */
export function defaultDeps(): NoiseDeps {
  let lib: typeof import("./assets") | null = null;
  return {
    supported: () =>
      typeof AudioContext !== "undefined" && typeof AudioWorkletNode !== "undefined" && typeof WebAssembly !== "undefined",
    createContext: () => new AudioContext({ sampleRate: NOISE_SAMPLE_RATE, latencyHint: "interactive" }),
    createStream: (track) => new MediaStream([track]),
    async loadAssets() {
      lib = await import("./assets");
      const wasmBinary = await lib.loadRnnoise({ url: lib.rnnoiseWasmUrl, simdUrl: lib.rnnoiseSimdWasmUrl });
      return { rnnoiseWorkletUrl: lib.rnnoiseWorkletUrl, gateWorkletUrl: lib.gateWorkletUrl, wasmBinary };
    },
    compile: (binary) => WebAssembly.compile(binary),
    createRnnoise(context, wasmBinary) {
      // El módulo ya se cargó en loadAssets (el import diferido está en caché).
      if (!lib) throw new NoiseSuppressionError("load");
      return new lib.RnnoiseWorkletNode(context, { maxChannels: 1, wasmBinary });
    },
    createGate: (context, threshold) =>
      new AudioWorkletNode(context, GATE_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: "explicit",
        processorOptions: { threshold },
      }),
  };
}

/** Reanuda el contexto sin esperar más de `ms`; el estado se comprueba después. */
async function resumeWithin(context: AudioContext, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      context.resume(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Procesador de pista de LiveKit: micrófono -> RNNoise -> puerta -> pista procesada.
 *
 * Reglas (plan, incremento 1): `init` limpia y lanza si algo falla o pasan 5 s; `restart` conserva el contexto y el umbral
 * y nunca lanza (si falla, deja `processedTrack` sin definir y avisa por `onFailure`); `destroy` es idempotente.
 */
export class NoiseSuppressionProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  readonly name = "cotorra-noise-suppression";
  processedTrack?: MediaStreamTrack;

  private readonly deps: NoiseDeps;
  private threshold: number;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private rnnoise: RnnoiseNode | null = null;
  private gate: AudioWorkletNode | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private suspendTimer: ReturnType<typeof setTimeout> | null = null;
  private failed = false;
  private destroyed = false;
  private epoch = 0;

  constructor(private readonly options: NoiseProcessorOptions) {
    this.deps = options.deps ?? defaultDeps();
    this.threshold = options.threshold;
  }

  /** Cambia el umbral de la puerta en marcha, sin recrear nada. */
  setThreshold(db: number): void {
    this.threshold = db;
    this.gate?.port.postMessage({ type: "threshold", value: db });
  }

  async init(opts: AudioProcessorOptions): Promise<void> {
    if (this.destroyed) throw new NoiseSuppressionError("context");
    const epoch = ++this.epoch;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new NoiseSuppressionError("timeout")), INIT_TIMEOUT_MS);
    });
    try {
      await Promise.race([this.start(opts.track, epoch), timeout]);
    } catch (error) {
      // Invalida lo que quede en vuelo y libera todo lo creado hasta ahora.
      this.epoch += 1;
      this.teardown();
      throw error instanceof NoiseSuppressionError ? error : new NoiseSuppressionError("load");
    } finally {
      clearTimeout(timer);
    }
  }

  async restart(opts: AudioProcessorOptions): Promise<void> {
    try {
      const context = this.context;
      const rnnoise = this.rnnoise;
      if (this.destroyed || this.failed || !context || !rnnoise || context.state === "closed") {
        throw new NoiseSuppressionError("restart");
      }
      if (context.state !== "running") await resumeWithin(context, RESUME_TIMEOUT_MS);
      if (context.state !== "running") throw new NoiseSuppressionError("context");
      this.source?.disconnect();
      this.source = context.createMediaStreamSource(this.deps.createStream(opts.track));
      this.source.connect(rnnoise);
    } catch {
      this.processedTrack = undefined;
      this.fail("restart");
    }
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    this.epoch += 1;
    this.teardown();
  }

  private assertCurrent(epoch: number): void {
    if (epoch !== this.epoch || this.destroyed) throw new NoiseSuppressionError("timeout");
  }

  private async start(track: MediaStreamTrack, epoch: number): Promise<void> {
    if (!this.deps.supported()) throw new NoiseSuppressionError("unsupported");

    let context: AudioContext;
    try {
      context = this.deps.createContext();
    } catch {
      throw new NoiseSuppressionError("context");
    }
    this.context = context;
    if (context.state !== "running") {
      try {
        await context.resume();
      } catch {
        throw new NoiseSuppressionError("context");
      }
    }
    this.assertCurrent(epoch);
    if (context.state !== "running" || context.sampleRate !== NOISE_SAMPLE_RATE) throw new NoiseSuppressionError("context");

    let assets: NoiseAssets;
    try {
      assets = await this.deps.loadAssets();
    } catch {
      throw new NoiseSuppressionError("load");
    }
    this.assertCurrent(epoch);
    try {
      await this.deps.compile(assets.wasmBinary);
    } catch {
      throw new NoiseSuppressionError("compile");
    }
    this.assertCurrent(epoch);
    try {
      await context.audioWorklet.addModule(assets.rnnoiseWorkletUrl);
      await context.audioWorklet.addModule(assets.gateWorkletUrl);
    } catch {
      throw new NoiseSuppressionError("worklet");
    }
    this.assertCurrent(epoch);

    await this.probe(context, assets.wasmBinary, epoch);

    // Prueba superada: se arma la cadena real con el micrófono.
    try {
      const rnnoise = this.deps.createRnnoise(context, assets.wasmBinary);
      const gate = this.deps.createGate(context, this.threshold);
      const destination = context.createMediaStreamDestination();
      destination.channelCount = 1;
      this.rnnoise = rnnoise;
      this.gate = gate;
      this.destination = destination;
      rnnoise.onprocessorerror = () => this.fail("processor");
      gate.onprocessorerror = () => this.fail("processor");
      gate.port.onmessage = (event: MessageEvent<GateLevelMessage>) => {
        if (event.data?.type === "level") this.options.onLevel?.(event.data);
      };
      this.source = context.createMediaStreamSource(this.deps.createStream(track));
      this.source.connect(rnnoise);
      rnnoise.connect(gate);
      gate.connect(destination);
    } catch {
      throw new NoiseSuppressionError("worklet");
    }
    const processed = this.destination?.stream.getAudioTracks()[0];
    if (!processed) throw new NoiseSuppressionError("worklet");
    this.processedTrack = processed;
    context.onstatechange = () => this.watchContext();
  }

  /** Pasa un ruido interno por un RNNoise propio y exige salida distinta de cero: un RNNoise mudo (WASM sin compilar) no la da. */
  private async probe(context: AudioContext, wasmBinary: ArrayBuffer, epoch: number): Promise<void> {
    let node: RnnoiseNode | null = null;
    let noise: AudioBufferSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let sink: GainNode | null = null;
    try {
      node = this.deps.createRnnoise(context, wasmBinary);
      const frames = NOISE_SAMPLE_RATE / 2;
      const buffer = context.createBuffer(1, frames, NOISE_SAMPLE_RATE);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < frames; i += 1) data[i] = (Math.random() * 2 - 1) * 0.3;
      noise = context.createBufferSource();
      noise.buffer = buffer;
      noise.loop = true;
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      // El analizador no se procesa si el grafo no llega al destino: ganancia 0 hacia la salida.
      sink = context.createGain();
      sink.gain.value = 0;
      noise.connect(node);
      node.connect(analyser);
      analyser.connect(sink);
      sink.connect(context.destination);
      noise.start();

      const samples = new Float32Array(analyser.fftSize);
      for (let waited = 0; waited <= PROBE_TIMEOUT_MS; waited += PROBE_INTERVAL_MS) {
        await sleep(PROBE_INTERVAL_MS);
        this.assertCurrent(epoch);
        analyser.getFloatTimeDomainData(samples);
        for (let i = 0; i < samples.length; i += 1) if ((samples[i] ?? 0) !== 0) return;
      }
      throw new NoiseSuppressionError("silent");
    } catch (error) {
      throw error instanceof NoiseSuppressionError ? error : new NoiseSuppressionError("worklet");
    } finally {
      try {
        noise?.stop();
      } catch {
        // Ya parado.
      }
      noise?.disconnect();
      analyser?.disconnect();
      sink?.disconnect();
      node?.disconnect();
      try {
        node?.destroy();
      } catch {
        // Nada que liberar.
      }
    }
  }

  /** Un contexto que se suspende y no se reanuda en 1 s deja de ser fiable. */
  private watchContext(): void {
    const context = this.context;
    if (!context || this.destroyed || this.failed) return;
    if (context.state === "running") {
      if (this.suspendTimer) clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
      return;
    }
    if (this.suspendTimer) return;
    void context.resume().catch(() => undefined);
    this.suspendTimer = setTimeout(() => {
      this.suspendTimer = null;
      if (this.context && this.context.state !== "running") this.fail("context");
    }, SUSPEND_GRACE_MS);
  }

  private fail(reason: NoiseFailure): void {
    if (this.failed || this.destroyed) return;
    this.failed = true;
    try {
      this.options.onFailure(reason);
    } catch {
      // Un aviso que lanza no debe romper al SDK ni a `restart`.
    }
  }

  private teardown(): void {
    if (this.suspendTimer) clearTimeout(this.suspendTimer);
    this.suspendTimer = null;
    const { context, source, rnnoise, gate, destination } = this;
    this.context = null;
    this.source = null;
    this.rnnoise = null;
    this.gate = null;
    this.destination = null;
    const processed = this.processedTrack;
    this.processedTrack = undefined;
    try {
      source?.disconnect();
      rnnoise?.disconnect();
      gate?.disconnect();
      if (gate) {
        gate.onprocessorerror = null;
        gate.port.onmessage = null;
      }
      if (rnnoise) rnnoise.onprocessorerror = null;
    } catch {
      // Nodos ya desconectados.
    }
    try {
      rnnoise?.destroy();
    } catch {
      // Nada que liberar.
    }
    // El SDK no detiene la pista procesada al destruir el procesador.
    try {
      processed?.stop();
      destination?.stream.getTracks().forEach((t) => t.stop());
    } catch {
      // Ya detenida.
    }
    if (context) {
      context.onstatechange = null;
      if (context.state !== "closed") void context.close().catch(() => undefined);
    }
  }
}
