import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_TEXT, MAX_FILE_BYTES, prepareSound, SoundFileError, TOO_BIG_TEXT, UNREADABLE_TEXT, type Decode } from "./prepareSound";

/** Doble de `AudioBuffer`: un valor constante por canal. */
function audio(length: number, ...channels: number[]): AudioBuffer {
  const data = channels.map((v) => new Float32Array(length).fill(v));
  return { length, numberOfChannels: data.length, getChannelData: (i: number) => data[i]! } as unknown as AudioBuffer;
}
const decoding = (buffer: AudioBuffer) => vi.fn<Decode>().mockResolvedValue(buffer);
const file = (size = 100) => new Blob([new Uint8Array(size)]);
const samplesOf = (base64: string) => {
  const wav = Buffer.from(base64, "base64");
  return Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + i * 2));
};

afterEach(() => void vi.unstubAllGlobals());

describe("preparar un sonido", () => {
  it("de más de 5 s se queda en 240 000 muestras, con un fundido final de 10 ms", async () => {
    const result = await prepareSound(file(), decoding(audio(240_001, 0.5)));
    const samples = samplesOf(result.audio);
    expect(samples).toHaveLength(240_000);
    expect(result).toMatchObject({ durationMs: 5000, trimmed: true });
    expect(samples[239_519]).toBe(16384);
    expect(samples[239_520]).toBeLessThan(16384);
    expect(samples[239_760]).toBeCloseTo(8175, -2);
    expect(samples.at(-1)).toBe(0);
  });

  it.each([[1], [4_800], [240_000]])("de %i muestras conserva su duración, sin relleno ni fundido", async (length) => {
    const result = await prepareSound(file(), decoding(audio(length, 0.5)));
    const samples = samplesOf(result.audio);
    expect(samples).toHaveLength(length);
    expect(samples.at(-1)).toBe(16384);
    expect(result.trimmed).toBe(false);
    expect(result.durationMs).toBe(Math.ceil(length / 48));
  });

  it("mezcla los canales a mono", async () => {
    const result = await prepareSound(file(), decoding(audio(10, 0.75, -0.25)));
    expect(samplesOf(result.audio)).toEqual(Array(10).fill(8192));
  });

  it("decodifica en un contexto a 48 000 Hz, que es quien remuestrea", async () => {
    const decodeAudioData = vi.fn().mockResolvedValue(audio(48, 0));
    const context = vi.fn(function () {
      return { decodeAudioData };
    });
    vi.stubGlobal("OfflineAudioContext", context);
    await prepareSound(file(7));
    expect(context).toHaveBeenCalledExactlyOnceWith(1, 1, 48_000);
    expect((decodeAudioData.mock.calls[0]![0] as ArrayBuffer).byteLength).toBe(7);
  });

  it("de más de 10 MB o vacío se rechaza sin leerlo", async () => {
    const decode = decoding(audio(1, 0));
    const big = { size: MAX_FILE_BYTES + 1, arrayBuffer: vi.fn() } as unknown as Blob;
    await expect(prepareSound(big, decode)).rejects.toEqual(new SoundFileError(TOO_BIG_TEXT));
    const empty = { size: 0, arrayBuffer: vi.fn() } as unknown as Blob;
    await expect(prepareSound(empty, decode)).rejects.toEqual(new SoundFileError(EMPTY_TEXT));
    expect(big.arrayBuffer).not.toHaveBeenCalled();
    expect(empty.arrayBuffer).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it("de 10 MB justos se admite", async () => {
    await expect(prepareSound(file(MAX_FILE_BYTES), decoding(audio(1, 0)))).resolves.toBeTruthy();
  });

  it("lo que no se decodifica o no tiene muestras se explica", async () => {
    await expect(prepareSound(file(), vi.fn<Decode>().mockRejectedValue(new Error("EncodingError")))).rejects.toThrow(UNREADABLE_TEXT);
    await expect(prepareSound(file(), decoding(audio(0, 0)))).rejects.toThrow(UNREADABLE_TEXT);
  });
});
