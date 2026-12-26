import { describe, expect, it, vi } from "vitest";
import { createLevelStore, startMicTest, type MicTestDeps } from "./micTest";
import type { NoiseSuppressionProcessor, NoiseProcessorOptions } from "./processor";

function makeStream() {
  const track = { stop: vi.fn() };
  return { track, stream: { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream };
}

function makeDeps(overrides: { getUserMedia?: MicTestDeps["getUserMedia"]; initError?: Error } = {}) {
  const { track, stream } = makeStream();
  const state = { options: null as NoiseProcessorOptions | null };
  const processor = {
    init: vi.fn(async () => {
      if (overrides.initError) throw overrides.initError;
    }),
    destroy: vi.fn(async () => undefined),
    setThreshold: vi.fn(),
  };
  const deps: MicTestDeps = {
    getUserMedia: overrides.getUserMedia ?? vi.fn(async () => stream),
    createProcessor: (options) => {
      state.options = options;
      return processor as unknown as NoiseSuppressionProcessor;
    },
  };
  return { deps, track, processor, state };
}

describe("prueba local del micrófono", () => {
  it("pide el micrófono guardado con la nativa apagada, mide y no publica ni reproduce", async () => {
    const { deps, processor, state } = makeDeps();
    const onLevel = vi.fn();
    await startMicTest({ deviceId: "mic-1", threshold: -45, onLevel, onFailure: vi.fn() }, deps);
    const constraints = vi.mocked(deps.getUserMedia).mock.calls[0]![0].audio as Record<string, unknown>;
    expect(constraints).toMatchObject({ deviceId: { exact: "mic-1" }, noiseSuppression: false, voiceIsolation: false, echoCancellation: true });
    expect(state.options!.threshold).toBe(-45);
    expect(processor.init).toHaveBeenCalledTimes(1);
    state.options!.onLevel!({ type: "level", level: -30, open: true });
    expect(onLevel).toHaveBeenCalledWith({ type: "level", level: -30, open: true });
  });

  it("stop libera la captura y el procesador, es idempotente y silencia los niveles tardíos", async () => {
    const { deps, track, processor, state } = makeDeps();
    const onLevel = vi.fn();
    const test = await startMicTest({ deviceId: null, threshold: -50, onLevel, onFailure: vi.fn() }, deps);
    test.stop();
    test.stop();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(processor.destroy).toHaveBeenCalledTimes(1);
    state.options!.onLevel!({ type: "level", level: -10, open: true });
    expect(onLevel).not.toHaveBeenCalled();
  });

  it("setThreshold llega al procesador", async () => {
    const { deps, processor } = makeDeps();
    const test = await startMicTest({ deviceId: null, threshold: -50, onLevel: vi.fn(), onFailure: vi.fn() }, deps);
    test.setThreshold(-30);
    expect(processor.setThreshold).toHaveBeenCalledWith(-30);
  });

  it("si el micrófono guardado ya no existe, usa el predeterminado", async () => {
    const { stream } = makeStream();
    const getUserMedia = vi.fn<MicTestDeps["getUserMedia"]>()
      .mockRejectedValueOnce(Object.assign(new Error("x"), { name: "OverconstrainedError" }))
      .mockResolvedValueOnce(stream);
    const { deps } = makeDeps({ getUserMedia });
    await startMicTest({ deviceId: "mic-viejo", threshold: -50, onLevel: vi.fn(), onFailure: vi.fn() }, deps);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect((getUserMedia.mock.calls[1]![0].audio as Record<string, unknown>).deviceId).toBeUndefined();
  });

  it("un permiso denegado se propaga sin reintentar", async () => {
    const getUserMedia = vi.fn<MicTestDeps["getUserMedia"]>().mockRejectedValue(Object.assign(new Error("x"), { name: "NotAllowedError" }));
    const { deps } = makeDeps({ getUserMedia });
    await expect(startMicTest({ deviceId: "mic-1", threshold: -50, onLevel: vi.fn(), onFailure: vi.fn() }, deps)).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("si el procesador no arranca, rechaza y no deja la captura abierta", async () => {
    const { deps, track, processor } = makeDeps({ initError: new Error("compile") });
    await expect(startMicTest({ deviceId: null, threshold: -50, onLevel: vi.fn(), onFailure: vi.fn() }, deps)).rejects.toThrow("compile");
    expect(track.stop).toHaveBeenCalled();
    expect(processor.destroy).toHaveBeenCalled();
  });

  it("un fallo durante la prueba cierra la captura y avisa una vez", async () => {
    const { deps, track, state } = makeDeps();
    const onFailure = vi.fn();
    await startMicTest({ deviceId: null, threshold: -50, onLevel: vi.fn(), onFailure }, deps);
    state.options!.onFailure("processor");
    state.options!.onFailure("processor");
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(track.stop).toHaveBeenCalled();
  });
});

describe("almacén de nivel", () => {
  it("avisa al cambiar y al reiniciar, y respeta la baja", () => {
    const store = createLevelStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.set({ type: "level", level: -20, open: true });
    store.reset();
    store.reset();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().level).toBe(-100);
    off();
    store.set({ type: "level", level: -20, open: true });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
