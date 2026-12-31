import { afterEach, describe, expect, it, vi } from "vitest";
import { initialClip, totalSteps, type Clip } from "./clip";
import {
  cutSound, EMPTY_TEXT, MAX_FILE_BYTES, MAX_SOURCE_SAMPLES, openSound, SoundFileError, TOO_BIG_TEXT, UNREADABLE_TEXT,
  type Decode, type OpenedSound,
} from "./prepareSound";
import { encodeWav, toBase64 } from "./wav";

/** Doble de `AudioBuffer`: un valor constante por canal. */
function audio(length: number, ...channels: number[]): AudioBuffer {
  const data = channels.map((v) => new Float32Array(length).fill(v));
  return { length, numberOfChannels: data.length, getChannelData: (i: number) => data[i]! } as unknown as AudioBuffer;
}
const decoding = (buffer: AudioBuffer) => vi.fn<Decode>().mockResolvedValue(buffer);
const file = (size = 100) => new Blob([new Uint8Array(size)]);
const open = (buffer: AudioBuffer) => openSound(file(), decoding(buffer));
const initial = (sound: OpenedSound) => cutSound(sound, initialClip(totalSteps(sound.samples.length)));
const clip = (start: number, end: number): Clip => ({ start, length: end - start });
const int16 = (samples: Float32Array) => {
  const wav = Buffer.from(encodeWav(samples));
  return Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + i * 2));
};

/** La preparación anterior al selector de tramo, copiada tal cual (commit c705c06): el patrón con el que comparar. */
function before(buffer: AudioBuffer): string {
  const length = Math.min(buffer.length, 240_000);
  const mono = new Float32Array(length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) mono[i]! += data[i]! / buffer.numberOfChannels;
  }
  if (buffer.length > 240_000) {
    for (let i = 0; i < 480; i++) mono[length - 480 + i]! *= (480 - 1 - i) / 480;
  }
  return toBase64(encodeWav(mono));
}

/** Ruido repetible y distinto en cada canal. */
function noise(length: number, channels: number): AudioBuffer {
  let seed = 7;
  const data = Array.from({ length: channels }, () =>
    Float32Array.from({ length }, () => ((seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647) * 2 - 1),
  );
  return { length, numberOfChannels: channels, getChannelData: (i: number) => data[i]! } as unknown as AudioBuffer;
}

afterEach(() => void vi.unstubAllGlobals());

describe("sin tocar el tramo", () => {
  it.each([
    [300_000, 2],
    [240_001, 1],
    [240_000, 3],
    [100_001, 2],
    [4_800, 1],
    [1, 2],
  ])("de %i muestras y %i canales sale el mismo WAV, byte a byte, que antes del selector", async (length, channels) => {
    const buffer = noise(length, channels);
    const after = toBase64(encodeWav(initial(await open(buffer))));
    expect(after === before(buffer)).toBe(true);
  });
});

describe("abrir un archivo", () => {
  it("lo mezcla a mono y guarda su duración", async () => {
    const sound = await open(audio(10, 0.75, -0.25));
    expect(int16(sound.samples)).toEqual(Array(10).fill(8192));
    expect(sound.length).toBe(10);
  });

  it("aunque ya sea mono, copia: no conserva el audio decodificado", async () => {
    const buffer = audio(10, 0.5);
    const sound = await open(buffer);
    expect(sound.samples.buffer).not.toBe(buffer.getChannelData(0).buffer);
    buffer.getChannelData(0).fill(0);
    expect(sound.samples[0]).toBe(0.5);
  });

  it("de más de 10 minutos guarda solo los 10 primeros y recuerda cuánto dura", async () => {
    // Sin reservar dos veces 10 minutos: el doble devuelve un único canal que se lee por índice.
    const data = new Float32Array(MAX_SOURCE_SAMPLES + 5);
    const sound = await open({ length: data.length, numberOfChannels: 1, getChannelData: () => data } as unknown as AudioBuffer);
    expect(sound.samples).toHaveLength(MAX_SOURCE_SAMPLES);
    expect(sound.length).toBe(MAX_SOURCE_SAMPLES + 5);
  });

  it("decodifica en un contexto a 48 000 Hz, que es quien remuestrea", async () => {
    const decodeAudioData = vi.fn().mockResolvedValue(audio(48, 0));
    const context = vi.fn(function () {
      return { decodeAudioData };
    });
    vi.stubGlobal("OfflineAudioContext", context);
    await openSound(file(7));
    expect(context).toHaveBeenCalledExactlyOnceWith(1, 1, 48_000);
    expect((decodeAudioData.mock.calls[0]![0] as ArrayBuffer).byteLength).toBe(7);
  });

  it("de más de 10 MB o vacío se rechaza sin leerlo", async () => {
    const decode = decoding(audio(1, 0));
    const big = { size: MAX_FILE_BYTES + 1, arrayBuffer: vi.fn() } as unknown as Blob;
    await expect(openSound(big, decode)).rejects.toEqual(new SoundFileError(TOO_BIG_TEXT));
    const empty = { size: 0, arrayBuffer: vi.fn() } as unknown as Blob;
    await expect(openSound(empty, decode)).rejects.toEqual(new SoundFileError(EMPTY_TEXT));
    expect(big.arrayBuffer).not.toHaveBeenCalled();
    expect(empty.arrayBuffer).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it("de 10 MB justos se admite", async () => {
    await expect(openSound(file(MAX_FILE_BYTES), decoding(audio(1, 0)))).resolves.toBeTruthy();
  });

  it("lo que no se decodifica o no tiene muestras se explica", async () => {
    await expect(openSound(file(), vi.fn<Decode>().mockRejectedValue(new Error("EncodingError")))).rejects.toThrow(UNREADABLE_TEXT);
    await expect(open(audio(0, 0))).rejects.toThrow(UNREADABLE_TEXT);
  });
});

describe("cortar el tramo", () => {
  const sound: OpenedSound = { samples: new Float32Array(480_000).fill(0.5), length: 480_000 };

  it("por el medio funde los dos extremos, 10 ms cada uno, sin tocar el original", () => {
    const cut = int16(cutSound(sound, clip(20, 60)));
    expect(cut).toHaveLength(96_000);
    expect(cut[0]).toBe(0);
    expect(cut[240]).toBeCloseTo(8192, -2);
    expect(cut[480]).toBe(16384);
    expect(cut[95_519]).toBe(16384);
    expect(cut[95_760]).toBeCloseTo(8175, -2);
    expect(cut.at(-1)).toBe(0);
    expect(sound.samples[48_000]).toBe(0.5);
  });

  it("desde el principio solo funde el final", () => {
    const cut = int16(cutSound(sound, clip(0, 20)));
    expect(cut[0]).toBe(16384);
    expect(cut.at(-1)).toBe(0);
  });

  it("hasta el final solo funde el principio", () => {
    const cut = int16(cutSound(sound, clip(180, 200)));
    expect(cut[0]).toBe(0);
    expect(cut.at(-1)).toBe(16384);
  });

  it("el archivo entero no lleva fundidos", () => {
    const short = { samples: new Float32Array(4_800).fill(0.5), length: 4_800 };
    expect(int16(cutSound(short, clip(0, 2)))).toEqual(Array(4_800).fill(16384));
  });

  it("donde acaban los 10 minutos también se funde si el archivo sigue", () => {
    const limited = { samples: new Float32Array(48_000).fill(0.5), length: 48_001 };
    expect(int16(cutSound(limited, clip(0, 20))).at(-1)).toBe(0);
  });
});
