/**
 * Reglas del tramo que se añade (RF-18). Todo se cuenta en pasos enteros de 0,05 s, sin decimales. El último paso de un
 * archivo puede ser parcial: el final se limita a sus muestras, y así el tramo llega al final exacto.
 */
export const STEP_SAMPLES = 2_400;
export const MIN_STEPS = 2; // 0,1 s
export const MAX_STEPS = 100; // 5 s

/** En pasos: dónde empieza el tramo y la duración elegida. Cerca del final caben menos (ver `shownSteps`). */
export interface Clip {
  start: number;
  length: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const totalSteps = (samples: number) => Math.ceil(samples / STEP_SAMPLES);
/** Un archivo de 0,1 s o menos se usa entero. */
export const adjustable = (total: number) => total > MIN_STEPS;
export const initialClip = (total: number): Clip => ({ start: 0, length: Math.min(total, MAX_STEPS) });
/** La duración elegida o, si no cabe, hasta el final del archivo. */
export const shownSteps = (clip: Clip, total: number) => Math.min(clip.length, total - clip.start);

/** «Inicio»: recorre el archivo entero sin olvidar la duración elegida, que se recupera al volver atrás. */
export const moveStart = (clip: Clip, value: number, total: number): Clip => ({
  start: clamp(value, 0, total - MIN_STEPS),
  length: clip.length,
});

/** «Duración»: se detiene en el final del archivo. Si lo que se ve no cambia, se conserva la elegida. */
export function setLength(clip: Clip, value: number, total: number): Clip {
  const length = clamp(value, MIN_STEPS, Math.min(MAX_STEPS, total - clip.start));
  return length === shownSteps(clip, total) ? clip : { start: clip.start, length };
}

/** El tramo entero, con la duración que se ve: se detiene en los bordes. Sin moverse, queda como estaba. */
export function moveClip(clip: Clip, value: number, total: number): Clip {
  const length = shownSteps(clip, total);
  const start = clamp(value, 0, total - length);
  return start === clip.start ? clip : { start, length };
}

/** Muestras que abarca el tramo: `from` incluida y `to` excluida. */
export const clipRange = (clip: Clip, samples: number) => ({
  from: clip.start * STEP_SAMPLES,
  to: Math.min((clip.start + clip.length) * STEP_SAMPLES, samples),
});

/** «2,5 s» o «1 min 2,5 s»; con `spoken`, las palabras enteras para los lectores de pantalla. */
export function formatTime(seconds: number, spoken = false): string {
  const hundredths = Math.round(seconds * 100);
  const minutes = Math.floor(hundredths / 6_000);
  const rest = (hundredths - minutes * 6_000) / 100;
  const text = rest.toLocaleString("es", { maximumFractionDigits: 2 });
  if (!spoken) return minutes ? `${minutes} min ${text} s` : `${text} s`;
  const unit = `${text} ${rest === 1 ? "segundo" : "segundos"}`;
  return minutes ? `${minutes} ${minutes === 1 ? "minuto" : "minutos"} y ${unit}` : unit;
}
