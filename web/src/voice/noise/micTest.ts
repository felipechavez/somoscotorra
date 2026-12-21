import { NoiseSuppressionProcessor, type NoiseFailure, type NoiseProcessorOptions } from "./processor";
import type { GateLevelMessage } from "./gate";

/** Prueba local del micrófono: mide el nivel con RNNoise y la puerta, sin publicar ni reproducir nada. */
export interface MicTest {
  setThreshold(db: number): void;
  /** Termina la captura y libera el procesador. Idempotente. */
  stop(): void;
}

export type MicTestDeps = {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createProcessor(options: NoiseProcessorOptions): NoiseSuppressionProcessor;
};

export type MicTestOptions = {
  /** Micrófono guardado (null = predeterminado). */
  deviceId: string | null;
  threshold: number;
  onLevel: (message: GateLevelMessage) => void;
  /** El procesador dejó de funcionar durante la prueba; la captura ya se ha cerrado. */
  onFailure: (reason: NoiseFailure) => void;
};

const defaultDeps: MicTestDeps = {
  getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  createProcessor: (options) => new NoiseSuppressionProcessor(options),
};

/** Las mismas opciones que la llamada con la supresión activa: nativa sin ruido ni aislamiento, eco y ganancia con el navegador. */
const audioOptions = { noiseSuppression: false, voiceIsolation: false, echoCancellation: true, autoGainControl: true };

async function capture(deps: MicTestDeps, deviceId: string | null): Promise<MediaStream> {
  if (deviceId) {
    try {
      return await deps.getUserMedia({ audio: { ...audioOptions, deviceId: { exact: deviceId } } as MediaTrackConstraints });
    } catch (error) {
      // El micrófono guardado ya no existe: se prueba el predeterminado. Un permiso denegado sí se propaga.
      const name = (error as { name?: string }).name;
      if (name !== "OverconstrainedError" && name !== "NotFoundError") throw error;
    }
  }
  return deps.getUserMedia({ audio: audioOptions as MediaTrackConstraints });
}

/** Abre el micrófono y arranca el procesador. Rechaza si no hay permiso o la supresión no funciona (sin dejar nada abierto). */
export async function startMicTest(options: MicTestOptions, deps: MicTestDeps = defaultDeps): Promise<MicTest> {
  const stream = await capture(deps, options.deviceId);
  let stopped = false;
  const processor: NoiseSuppressionProcessor = deps.createProcessor({
    threshold: options.threshold,
    onLevel: (message) => {
      if (!stopped) options.onLevel(message);
    },
    onFailure: (reason) => {
      if (stopped) return;
      stop();
      options.onFailure(reason);
    },
  });
  function stop(): void {
    if (stopped) return;
    stopped = true;
    for (const track of stream.getTracks()) track.stop();
    void processor.destroy().catch(() => undefined);
  }
  const track = stream.getAudioTracks()[0];
  try {
    if (!track) throw new Error("sin pista");
    // El procesador usa su propio AudioContext: no necesita el de ninguna sala.
    await processor.init({ kind: "audio", track, audioContext: undefined } as unknown as Parameters<NoiseSuppressionProcessor["init"]>[0]);
  } catch (error) {
    stop();
    throw error;
  }
  return {
    setThreshold: (db) => processor.setThreshold(db),
    stop,
  };
}

/** Almacén mínimo del último nivel medido: el medidor se suscribe aquí sin pasar por el estado del componente. */
export function createLevelStore() {
  const floor: GateLevelMessage = { type: "level", level: -100, open: false };
  let current = floor;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => current,
    set(message: GateLevelMessage) {
      current = message;
      emit();
    },
    reset() {
      if (current === floor) return;
      current = floor;
      emit();
    },
  };
}
