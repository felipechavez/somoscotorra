/**
 * Reglas del tramo que se añade (RF-18). Todo se cuenta en pasos enteros de 0,05 s, sin decimales. El último paso de un
 * archivo puede ser parcial: el final se limita a sus muestras, y así «Fin» llega al final exacto.
 */
export const STEP_SAMPLES = 2_400;
export const MIN_STEPS = 2; // 0,1 s
export const MAX_STEPS = 100; // 5 s
/** Lo que se ve de un archivo largo: 15 s. */
export const ZONE_STEPS = 300;
/** Avance de «Zona del archivo»: 1 s. */
export const ZONE_JUMP = 20;

/** En pasos desde el principio del archivo: primero visible (`zone`) y extremos del tramo, siempre dentro de la zona. */
export interface Clip {
  zone: number;
  start: number;
  end: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const totalSteps = (samples: number) => Math.ceil(samples / STEP_SAMPLES);
export const zoneSize = (total: number) => Math.min(total, ZONE_STEPS);
/** Un archivo de 0,1 s o menos se usa entero. */
export const adjustable = (total: number) => total > MIN_STEPS;
export const initialClip = (total: number): Clip => ({ zone: 0, start: 0, end: Math.min(total, MAX_STEPS) });

/** «Inicio»: se detiene a 0,1 s de «Fin»; si se aleja más de 5 s, «Fin» lo sigue. */
export function moveStart(clip: Clip, value: number): Clip {
  const start = clamp(value, clip.zone, clip.end - MIN_STEPS);
  return { zone: clip.zone, start, end: Math.min(clip.end, start + MAX_STEPS) };
}

export function moveEnd(clip: Clip, value: number, total: number): Clip {
  const end = clamp(value, clip.start + MIN_STEPS, clip.zone + zoneSize(total));
  return { zone: clip.zone, start: Math.max(clip.start, end - MAX_STEPS), end };
}

/** El tramo entero, sin cambiar de duración: se detiene en los bordes de la zona. */
export function moveClip(clip: Clip, start: number, total: number): Clip {
  const length = clip.end - clip.start;
  const next = clamp(start, clip.zone, clip.zone + zoneSize(total) - length);
  return { zone: clip.zone, start: next, end: next + length };
}

/** Último valor de «Zona del archivo»; la última posición puede avanzar menos de 1 s para acabar justo al final. */
export const zonePositions = (total: number) => Math.ceil((total - zoneSize(total)) / ZONE_JUMP);
export const zonePosition = (clip: Clip) => Math.ceil(clip.zone / ZONE_JUMP);

/** Mueve la zona y, con ella, el tramo, que conserva su duración y su lugar dentro. */
export function moveZone(clip: Clip, position: number, total: number): Clip {
  const zone = clamp(position * ZONE_JUMP, 0, total - zoneSize(total));
  const shift = zone - clip.zone;
  return { zone, start: clip.start + shift, end: clip.end + shift };
}

/** Muestras que abarca el tramo: `from` incluida y `to` excluida. */
export const clipRange = (clip: Clip, samples: number) => ({
  from: clip.start * STEP_SAMPLES,
  to: Math.min(clip.end * STEP_SAMPLES, samples),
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
