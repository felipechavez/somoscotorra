import { clipRange, type Clip } from "./clip";
import { SAMPLE_RATE } from "./wav";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Lo que se conserva de un archivo mientras se elige el tramo: 10 minutos en mono, unos 115 MB. */
export const MAX_SOURCE_SAMPLES = 10 * 60 * SAMPLE_RATE;
/** Fundido (10 ms) en cada corte, para que no chasquee. */
export const FADE_SAMPLES = SAMPLE_RATE / 100;

export const TOO_BIG_TEXT = "El archivo supera los 10 MB.";
export const EMPTY_TEXT = "El archivo está vacío.";
export const UNREADABLE_TEXT = "El navegador no puede leer este archivo como audio.";

/** Motivo por el que un archivo no sirve; su texto se enseña tal cual. */
export class SoundFileError extends Error {}

export interface OpenedSound {
  /** Copia en mono de los 10 primeros minutos como máximo. Se puede vaciar para soltar la memoria. */
  samples: Float32Array;
  /** Muestras del archivo entero. */
  length: number;
}

export type Decode = (bytes: ArrayBuffer) => Promise<AudioBuffer>;

/** `decodeAudioData` entrega las muestras a la frecuencia del contexto: con 48 000 Hz ya remuestrea. */
const decodeAt48k: Decode = (bytes) => new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(bytes);

/** Siempre una copia, también si ya era mono: una vista mantendría vivo el audio decodificado entero. */
function inMono(buffer: AudioBuffer): Float32Array {
  const length = Math.min(buffer.length, MAX_SOURCE_SAMPLES);
  const mono = new Float32Array(length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) mono[i]! += data[i]! / buffer.numberOfChannels;
  }
  return mono;
}

/**
 * Abre un archivo de audio, todo en el navegador: ni el archivo ni su nombre van a la red o a la consola. El tope de tamaño
 * se mira antes de leerlo; limita lo que se lee, no lo que ocupa al decodificarse, porque `decodeAudioData` decodifica el
 * archivo entero aunque luego solo se usen 5 segundos.
 */
export async function openSound(file: Blob, decode: Decode = decodeAt48k): Promise<OpenedSound> {
  if (file.size > MAX_FILE_BYTES) throw new SoundFileError(TOO_BIG_TEXT);
  if (file.size === 0) throw new SoundFileError(EMPTY_TEXT);
  let buffer: AudioBuffer;
  try {
    buffer = await decode(await file.arrayBuffer());
  } catch {
    throw new SoundFileError(UNREADABLE_TEXT);
  }
  if (buffer.length === 0) throw new SoundFileError(UNREADABLE_TEXT);
  return { samples: inMono(buffer), length: buffer.length };
}

/**
 * Las muestras del tramo, tal como se escuchan y se suben: con un fundido en cada extremo que no coincida con el del
 * archivo.
 */
export function cutSound(sound: OpenedSound, clip: Clip): Float32Array<ArrayBuffer> {
  const { from, to } = clipRange(clip, sound.samples.length);
  const cut = new Float32Array(sound.samples.subarray(from, to));
  const fade = Math.min(FADE_SAMPLES, cut.length);
  if (from > 0) {
    for (let i = 0; i < fade; i++) cut[i]! *= i / FADE_SAMPLES;
  }
  // Contra el archivo entero: el corte de los 10 minutos también se funde.
  if (to < sound.length) {
    for (let i = 0; i < fade; i++) cut[cut.length - fade + i]! *= (fade - 1 - i) / FADE_SAMPLES;
  }
  return cut;
}
