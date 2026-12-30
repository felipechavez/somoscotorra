import { describe, expect, it } from "vitest";
import { encodeWav, toBase64 } from "./wav";

const u16 = (n: number) => [n & 0xff, n >> 8];
const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24];
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));

describe("WAV para la API", () => {
  it("la cabecera es byte a byte la de 44 bytes que exige la API", () => {
    const wav = encodeWav(new Float32Array(3));
    expect([...wav.subarray(0, 44)]).toEqual([
      ...text("RIFF"), ...u32(36 + 6), ...text("WAVEfmt "), ...u32(16), ...u16(1), ...u16(1), ...u32(48_000), ...u32(96_000),
      ...u16(2), ...u16(16), ...text("data"), ...u32(6),
    ]);
    expect(wav.length).toBe(50);
  });

  it("escribe en 16 bits y recorta al extremo lo que se sale; un NaN queda en silencio", () => {
    const wav = encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1, 3, -3, NaN]));
    const view = new DataView(wav.buffer);
    const values = Array.from({ length: 8 }, (_, i) => view.getInt16(44 + i * 2, true));
    expect(values).toEqual([0, 16384, -16384, 32767, -32768, 32767, -32768, 0]);
  });

  it("5 segundos ocupan los 480 044 bytes del máximo y el base64 los conserva enteros", () => {
    const samples = Float32Array.from({ length: 240_000 }, (_, i) => Math.sin(i / 7));
    const wav = encodeWav(samples);
    expect(wav.length).toBe(480_044);
    const decoded = Buffer.from(toBase64(wav), "base64");
    expect(decoded.equals(Buffer.from(wav))).toBe(true);
  });
});
