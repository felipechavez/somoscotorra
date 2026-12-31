/**
 * El único formato que admite la API (`SoundAudio.cs`): WAV PCM de 16 bits, mono, a 48 000 Hz, con la cabecera de 44 bytes,
 * los datos y nada más.
 */
export const SAMPLE_RATE = 48_000;
export const HEADER_BYTES = 44;

/** Escribe las muestras (-1 a 1; lo que se salga se recorta al extremo) como el WAV que exige la API. */
export function encodeWav(samples: Float32Array): Uint8Array {
  const data = samples.length * 2;
  const wav = new Uint8Array(HEADER_BYTES + data);
  const view = new DataView(wav.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) wav[offset + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, wav.length - 8, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true); // tamaño del bloque «fmt »
  view.setUint16(20, 1, true); // PCM entero
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); // bytes por segundo
  view.setUint16(32, 2, true); // bytes por muestra
  view.setUint16(34, 16, true); // bits por muestra
  ascii(36, "data");
  view.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]! || 0)); // `|| 0`: un NaN queda en silencio
    view.setInt16(HEADER_BYTES + i * 2, Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), true);
  }
  return wav;
}

/** Base64 por tramos: pasar un archivo entero como argumentos a `fromCharCode` desbordaría la pila. */
export function toBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  return btoa(chunks.join(""));
}
