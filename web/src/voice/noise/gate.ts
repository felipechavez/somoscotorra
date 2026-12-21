/** Lógica pura de la puerta de ruido (sin Web Audio), para probarla sin navegador. */

/** Nombre con el que el worklet registra la puerta. */
export const GATE_PROCESSOR_NAME = "cotorra-noise-gate";

/** Mensaje del worklet al hilo principal, unas 20 veces por segundo. */
export type GateLevelMessage = { type: "level"; level: number; open: boolean };

export const GATE_HYSTERESIS_DB = 6;
export const GATE_HOLD_MS = 200;
export const GATE_ATTACK_MS = 5;
export const GATE_RELEASE_MS = 150;
/** Con este umbral (o menos) la puerta está siempre abierta. */
export const GATE_ALWAYS_OPEN_DB = -80;
/** Suelo del nivel medido, para el silencio digital. */
export const GATE_FLOOR_DB = -100;

/** Nivel RMS de un bloque, en dB respecto a la escala completa. */
export function levelDb(block: Float32Array): number {
  if (block.length === 0) return GATE_FLOOR_DB;
  let sum = 0;
  for (let i = 0; i < block.length; i += 1) sum += (block[i] ?? 0) ** 2;
  const rms = Math.sqrt(sum / block.length);
  return rms <= 0 ? GATE_FLOOR_DB : Math.max(GATE_FLOOR_DB, 20 * Math.log10(rms));
}

export class NoiseGate {
  private threshold: number;
  private open = false;
  private holdLeft = 0;
  private gain = 0;
  private readonly holdSamples: number;
  private readonly attackStep: number;
  private readonly releaseStep: number;

  constructor(
    sampleRate: number,
    threshold: number,
  ) {
    this.threshold = threshold;
    this.holdSamples = Math.round((GATE_HOLD_MS / 1000) * sampleRate);
    this.attackStep = 1 / ((GATE_ATTACK_MS / 1000) * sampleRate);
    this.releaseStep = 1 / ((GATE_RELEASE_MS / 1000) * sampleRate);
  }

  /** El umbral cambia en marcha, sin reiniciar el estado. */
  setThreshold(db: number): void {
    this.threshold = db;
  }

  /** `true` si la puerta deja pasar el audio (o está abriendo). */
  get isOpen(): boolean {
    return this.threshold <= GATE_ALWAYS_OPEN_DB || this.open;
  }

  /** Procesa un bloque (`input` y `output` pueden ser el mismo) y devuelve el nivel medido en dB. */
  process(input: Float32Array, output: Float32Array): number {
    const level = levelDb(input);
    const length = Math.min(input.length, output.length);

    if (this.threshold <= GATE_ALWAYS_OPEN_DB) {
      this.open = true;
      this.holdLeft = this.holdSamples;
    } else if (level > this.threshold) {
      this.open = true;
      this.holdLeft = this.holdSamples;
    } else if (level >= this.threshold - GATE_HYSTERESIS_DB) {
      // Zona de histéresis: no abre, pero tampoco empieza a cerrar.
      if (this.open) this.holdLeft = this.holdSamples;
    } else if (this.open) {
      this.holdLeft -= length;
      if (this.holdLeft <= 0) this.open = false;
    }

    const target = this.open ? 1 : 0;
    for (let i = 0; i < length; i += 1) {
      if (this.gain < target) this.gain = Math.min(target, this.gain + this.attackStep);
      else if (this.gain > target) this.gain = Math.max(target, this.gain - this.releaseStep);
      output[i] = (input[i] ?? 0) * this.gain;
    }
    return level;
  }
}
