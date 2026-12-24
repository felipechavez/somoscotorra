import type { AudioProcessorOptions } from "livekit-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GateLevelMessage } from "./gate";
import {
  INIT_TIMEOUT_MS,
  RESUME_TIMEOUT_MS,
  NOISE_SAMPLE_RATE,
  NoiseSuppressionProcessor,
  SUSPEND_GRACE_MS,
  type NoiseDeps,
  type NoiseFailure,
  type RnnoiseNode,
} from "./processor";

type FakeNode = {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  port: { postMessage: ReturnType<typeof vi.fn>; onmessage: ((event: unknown) => void) | null };
  onprocessorerror: (() => void) | null;
};

const fakeNode = (): FakeNode => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  destroy: vi.fn(),
  port: { postMessage: vi.fn(), onmessage: null },
  onprocessorerror: null,
});

type Setup = {
  state: "running" | "suspended" | "closed";
  /** Si es true, `resume()` no consigue poner el contexto en marcha. */
  stuck: boolean;
  /** Valor que devuelve el analizador de la prueba de arranque. */
  probeLevel: number;
  sampleRate: number;
};

function makeEnv(overrides: Partial<Setup> = {}) {
  const setup: Setup = { state: "running", stuck: false, probeLevel: 0.1, sampleRate: NOISE_SAMPLE_RATE, ...overrides };
  const processedTrack = { stop: vi.fn() };
  const destination = {
    channelCount: 2,
    stream: { getAudioTracks: () => [processedTrack], getTracks: () => [processedTrack] },
  };
  const sources: FakeNode[] = [];
  const nodes: FakeNode[] = [];
  const context = {
    get state() {
      return setup.state;
    },
    sampleRate: setup.sampleRate,
    destination: {},
    onstatechange: null as (() => void) | null,
    audioWorklet: { addModule: vi.fn(async () => undefined) },
    resume: vi.fn(async () => {
      if (!setup.stuck && setup.state !== "closed") setup.state = "running";
    }),
    close: vi.fn(async () => {
      setup.state = "closed";
    }),
    createMediaStreamSource: vi.fn(() => {
      const node = fakeNode();
      sources.push(node);
      return node;
    }),
    createMediaStreamDestination: vi.fn(() => destination),
    createBuffer: vi.fn((_c: number, frames: number) => ({ getChannelData: () => new Float32Array(frames) })),
    createBufferSource: vi.fn(() => ({ ...fakeNode(), start: vi.fn(), stop: vi.fn(), buffer: null, loop: false })),
    createAnalyser: vi.fn(() => ({
      ...fakeNode(),
      fftSize: 0,
      getFloatTimeDomainData: (array: Float32Array) => {
        array[0] = setup.probeLevel;
      },
    })),
    createGain: vi.fn(() => ({ ...fakeNode(), gain: { value: 1 } })),
  };
  const deps: NoiseDeps = {
    supported: vi.fn(() => true),
    createContext: vi.fn(() => context as unknown as AudioContext),
    createStream: vi.fn(() => ({}) as MediaStream),
    loadAssets: vi.fn(async () => ({ rnnoiseWorkletUrl: "/a.js", gateWorkletUrl: "/b.js", wasmBinary: new ArrayBuffer(8) })),
    compile: vi.fn(async () => ({})),
    createRnnoise: vi.fn(() => {
      const node = fakeNode();
      nodes.push(node);
      return node as unknown as RnnoiseNode;
    }),
    createGate: vi.fn(() => {
      const node = fakeNode();
      nodes.push(node);
      return node as unknown as AudioWorkletNode;
    }),
  };
  return { setup, context, deps, destination, processedTrack, sources, nodes };
}

const opts = (track: unknown = { id: "mic" }): AudioProcessorOptions =>
  ({ kind: "audio", track, audioContext: {} }) as unknown as AudioProcessorOptions;

function make(env: ReturnType<typeof makeEnv>, threshold = -50) {
  const failures: NoiseFailure[] = [];
  const levels: GateLevelMessage[] = [];
  const processor = new NoiseSuppressionProcessor({
    threshold,
    onFailure: (reason) => failures.push(reason),
    onLevel: (message) => levels.push(message),
    deps: env.deps,
  });
  return { processor, failures, levels };
}

/** Lanza `init`, deja correr el reloj y devuelve el motivo del rechazo (o null si no rechazó). */
async function initReason(processor: NoiseSuppressionProcessor): Promise<string | null> {
  const outcome = processor.init(opts()).then(
    () => null,
    (error: { reason?: string }) => error.reason ?? "otro",
  );
  await vi.advanceTimersByTimeAsync(INIT_TIMEOUT_MS + 1_000);
  return outcome;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("init: fallos", () => {
  it("sin soporte del navegador: lanza sin crear contexto", async () => {
    const env = makeEnv();
    vi.mocked(env.deps.supported).mockReturnValue(false);
    const { processor } = make(env);
    expect(await initReason(processor)).toBe("unsupported");
    expect(env.deps.createContext).not.toHaveBeenCalled();
    expect(processor.processedTrack).toBeUndefined();
  });

  it("fallo de descarga: lanza y cierra el contexto", async () => {
    const env = makeEnv();
    vi.mocked(env.deps.loadAssets).mockRejectedValue(new Error("red"));
    const { processor } = make(env);
    expect(await initReason(processor)).toBe("load");
    expect(env.context.close).toHaveBeenCalledTimes(1);
  });

  it("fallo de compilación (CSP): lanza y cierra el contexto", async () => {
    const env = makeEnv();
    vi.mocked(env.deps.compile).mockRejectedValue(new Error("CompileError"));
    const { processor } = make(env);
    expect(await initReason(processor)).toBe("compile");
    expect(env.context.audioWorklet.addModule).not.toHaveBeenCalled();
    expect(env.context.close).toHaveBeenCalledTimes(1);
  });

  it("fallo al registrar el worklet: lanza y cierra el contexto", async () => {
    const env = makeEnv();
    env.context.audioWorklet.addModule.mockRejectedValue(new Error("bloqueado"));
    const { processor } = make(env);
    expect(await initReason(processor)).toBe("worklet");
    expect(env.context.close).toHaveBeenCalledTimes(1);
  });

  it("contexto que no arranca: lanza", async () => {
    const env = makeEnv({ state: "suspended", stuck: true });
    const { processor } = make(env);
    expect(await initReason(processor)).toBe("context");
    expect(env.deps.loadAssets).not.toHaveBeenCalled();
    expect(env.context.close).toHaveBeenCalledTimes(1);
  });

  it("contexto que no admite 48 kHz: lanza", async () => {
    const env = makeEnv({ sampleRate: 44_100 });
    const { processor } = make(env);
    expect(await initReason(processor)).toBe("context");
  });

  it("RNNoise mudo: la prueba de arranque lanza y no conecta el micrófono", async () => {
    const env = makeEnv({ probeLevel: 0 });
    const { processor } = make(env);
    expect(await initReason(processor)).toBe("silent");
    expect(env.context.createMediaStreamSource).not.toHaveBeenCalled();
    expect(env.deps.createGate).not.toHaveBeenCalled();
    expect(env.nodes[0]?.destroy).toHaveBeenCalled(); // el RNNoise de la prueba se libera
    expect(env.context.close).toHaveBeenCalledTimes(1);
    expect(processor.processedTrack).toBeUndefined();
  });

  it("más de 5 s de preparación: lanza, cierra y descarta lo que llegue tarde", async () => {
    const env = makeEnv();
    let release: (value: Awaited<ReturnType<NoiseDeps["loadAssets"]>>) => void = () => undefined;
    vi.mocked(env.deps.loadAssets).mockReturnValue(new Promise((resolve) => (release = resolve)));
    const { processor } = make(env);
    expect(await initReason(processor)).toBe("timeout");
    expect(env.context.close).toHaveBeenCalledTimes(1);
    release({ rnnoiseWorkletUrl: "/a.js", gateWorkletUrl: "/b.js", wasmBinary: new ArrayBuffer(8) });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(env.context.audioWorklet.addModule).not.toHaveBeenCalled();
    expect(processor.processedTrack).toBeUndefined();
  });
});

describe("init: éxito", () => {
  it("arma la cadena micrófono -> RNNoise -> puerta -> destino y publica la pista procesada", async () => {
    const env = makeEnv();
    const { processor, levels } = make(env, -42);
    expect(await initReason(processor)).toBeNull();
    expect(processor.processedTrack).toBe(env.processedTrack);
    expect(env.deps.createGate).toHaveBeenCalledWith(env.context, -42);
    expect(env.destination.channelCount).toBe(1);
    expect(env.sources[0]?.connect).toHaveBeenCalled();
    // El RNNoise de la prueba y el real son nodos distintos.
    expect(env.deps.createRnnoise).toHaveBeenCalledTimes(2);
    expect(env.nodes[0]?.destroy).toHaveBeenCalled();
    expect(env.nodes[1]?.destroy).not.toHaveBeenCalled();
    // Los niveles de la puerta llegan a onLevel.
    const gate = env.nodes[2];
    gate?.port.onmessage?.({ data: { type: "level", level: -30, open: true } });
    expect(levels).toEqual([{ type: "level", level: -30, open: true }]);
  });

  it("setThreshold cambia el umbral en marcha por el puerto del worklet", async () => {
    const env = makeEnv();
    const { processor } = make(env);
    await initReason(processor);
    processor.setThreshold(-35);
    expect(env.nodes[2]?.port.postMessage).toHaveBeenCalledWith({ type: "threshold", value: -35 });
  });
});

describe("restart", () => {
  it("conserva el contexto, la puerta y el umbral, y reconecta el micrófono nuevo", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env, -50);
    await initReason(processor);
    processor.setThreshold(-30);
    const before = processor.processedTrack;
    await processor.restart(opts({ id: "otro-mic" }));
    expect(env.deps.createContext).toHaveBeenCalledTimes(1);
    expect(env.deps.createGate).toHaveBeenCalledTimes(1);
    expect(env.sources).toHaveLength(2);
    expect(env.sources[0]?.disconnect).toHaveBeenCalled();
    expect(env.sources[1]?.connect).toHaveBeenCalledWith(env.nodes[1]);
    expect(env.nodes[2]?.port.postMessage).toHaveBeenCalledWith({ type: "threshold", value: -30 });
    expect(processor.processedTrack).toBe(before);
    expect(failures).toEqual([]);
  });

  it("si falla no lanza: deja processedTrack sin definir y avisa una sola vez", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env);
    await initReason(processor);
    env.context.createMediaStreamSource.mockImplementation(() => {
      throw new Error("sin micrófono");
    });
    await expect(processor.restart(opts())).resolves.toBeUndefined();
    await expect(processor.restart(opts())).resolves.toBeUndefined();
    expect(processor.processedTrack).toBeUndefined();
    expect(failures).toEqual(["restart"]);
  });

  it("sin init previo no lanza y avisa del fallo", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env);
    await expect(processor.restart(opts())).resolves.toBeUndefined();
    expect(failures).toEqual(["restart"]);
  });

  it("con el contexto suspendido que no se reanuda no lanza", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env);
    await initReason(processor);
    env.setup.state = "suspended";
    env.setup.stuck = true;
    await expect(processor.restart(opts())).resolves.toBeUndefined();
    expect(failures).toEqual(["restart"]);
  });
});

describe("restart: límites", () => {
  it("un resume() que nunca termina no cuelga restart: falla de forma segura", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env);
    await initReason(processor);
    env.setup.state = "suspended";
    env.context.resume.mockImplementation(() => new Promise<void>(() => undefined));
    const outcome = processor.restart(opts());
    await vi.advanceTimersByTimeAsync(RESUME_TIMEOUT_MS + 10);
    await expect(outcome).resolves.toBeUndefined();
    expect(processor.processedTrack).toBeUndefined();
    expect(failures).toEqual(["restart"]);
  });

  it("un onFailure que lanza no hace rechazar restart", async () => {
    const env = makeEnv();
    const processor = new NoiseSuppressionProcessor({
      threshold: -50,
      onFailure: () => {
        throw new Error("avería");
      },
      deps: env.deps,
    });
    await initReason(processor);
    env.context.createMediaStreamSource.mockImplementation(() => {
      throw new Error("sin micrófono");
    });
    await expect(processor.restart(opts())).resolves.toBeUndefined();
    expect(processor.processedTrack).toBeUndefined();
  });
});

describe("vigilancia durante la llamada", () => {
  it("processorerror avisa una sola vez", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env);
    await initReason(processor);
    env.nodes[1]?.onprocessorerror?.();
    env.nodes[2]?.onprocessorerror?.();
    expect(failures).toEqual(["processor"]);
  });

  it("contexto suspendido que no se reanuda en 1 s avisa", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env);
    await initReason(processor);
    env.setup.state = "suspended";
    env.setup.stuck = true;
    env.context.onstatechange?.();
    await vi.advanceTimersByTimeAsync(SUSPEND_GRACE_MS - 100);
    expect(failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(failures).toEqual(["context"]);
  });

  it("contexto que vuelve a marchar dentro de 1 s no avisa", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env);
    await initReason(processor);
    env.setup.state = "suspended";
    env.context.onstatechange?.();
    await vi.advanceTimersByTimeAsync(0);
    env.setup.state = "running";
    env.context.onstatechange?.();
    await vi.advanceTimersByTimeAsync(SUSPEND_GRACE_MS * 2);
    expect(failures).toEqual([]);
  });
});

describe("destroy", () => {
  it("libera todo y es idempotente", async () => {
    const env = makeEnv();
    const { processor, failures } = make(env);
    await initReason(processor);
    await processor.destroy();
    await expect(processor.destroy()).resolves.toBeUndefined();
    expect(env.context.close).toHaveBeenCalledTimes(1);
    expect(env.processedTrack.stop).toHaveBeenCalled();
    expect(env.nodes[1]?.destroy).toHaveBeenCalled();
    expect(processor.processedTrack).toBeUndefined();
    // Un fallo posterior a destroy ya no interesa.
    env.nodes[1]?.onprocessorerror?.();
    expect(failures).toEqual([]);
  });

  it("destroy antes de init o tras un init fallido no lanza", async () => {
    const env = makeEnv({ probeLevel: 0 });
    const { processor } = make(env);
    await expect(processor.destroy()).resolves.toBeUndefined();
    const second = make(makeEnv({ probeLevel: 0 }));
    await initReason(second.processor);
    await expect(second.processor.destroy()).resolves.toBeUndefined();
  });

  it("un init tras destroy rechaza sin crear nada", async () => {
    const env = makeEnv();
    const { processor } = make(env);
    await processor.destroy();
    expect(await initReason(processor)).toBe("context");
    expect(env.deps.createContext).not.toHaveBeenCalled();
  });
});
