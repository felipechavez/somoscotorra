import { encodeWav, SAMPLE_RATE, toBase64 } from "./wav";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SECONDS = 5;
export const MAX_SAMPLES = MAX_SECONDS * SAMPLE_RATE;
/** Fundido final (10 ms) de lo que se recorta, para que no chasquee. */
export const FADE_SAMPLES = SAMPLE_RATE / 100;

export const TOO_BIG_TEXT = "El archivo supera los 10 MB.";
export const EMPTY_TEXT = "El archivo está vacío.";
export const UNREADABLE_TEXT = "El navegador no puede leer este archivo como audio.";

/** Motivo por el que un archivo no sirve; su texto se enseña tal cual. */
export class SoundFileError extends Error {}

export interface PreparedSound {
  /** El WAV que se sube, en base64. Es lo único del archivo que sale del navegador. */
  audio: string;
  durationMs: number;
  trimmed: boolean;
}

export type Decode = (bytes: ArrayBuffer) => Promise<AudioBuffer>;

/** `decodeAudioData` entrega las muestras a la frecuencia del contexto: con 48 000 Hz ya remuestrea. */
const decodeAt48k: Decode = (bytes) => new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(bytes);

/** Los primeros `MAX_SECONDS` del audio, mezclados a mono. */
function firstSecondsInMono(buffer: AudioBuffer): Float32Array {
  const length = Math.min(buffer.length, MAX_SAMPLES);
  const mono = new Float32Array(length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) mono[i]! += data[i]! / buffer.numberOfChannels;
  }
  if (buffer.length > MAX_SAMPLES) {
    for (let i = 0; i < FADE_SAMPLES; i++) mono[length - FADE_SAMPLES + i]! *= (FADE_SAMPLES - 1 - i) / FADE_SAMPLES;
  }
  return mono;
}

/**
 * Convierte un archivo de audio en lo que admite la API, todo en el navegador: ni el archivo ni su nombre van a la red o a
 * la consola. El tope de tamaño se mira antes de leerlo; limita lo que se lee, no lo que ocupa al decodificarse, porque
 * `decodeAudioData` decodifica el archivo entero aunque luego solo se usen 5 segundos.
 */
export async function prepareSound(file: Blob, decode: Decode = decodeAt48k): Promise<PreparedSound> {
  if (file.size > MAX_FILE_BYTES) throw new SoundFileError(TOO_BIG_TEXT);
  if (file.size === 0) throw new SoundFileError(EMPTY_TEXT);
  let buffer: AudioBuffer;
  try {
    buffer = await decode(await file.arrayBuffer());
  } catch {
    throw new SoundFileError(UNREADABLE_TEXT);
  }
  if (buffer.length === 0) throw new SoundFileError(UNREADABLE_TEXT);
  const samples = firstSecondsInMono(buffer);
  return {
    audio: toBase64(encodeWav(samples)),
    durationMs: Math.ceil((samples.length * 1000) / SAMPLE_RATE),
    trimmed: buffer.length > MAX_SAMPLES,
  };
}
