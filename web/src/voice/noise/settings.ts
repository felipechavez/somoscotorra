import { useSyncExternalStore } from "react";

export const NOISE_KEY = "somoscotorra.voice.noiseSuppression";
export const THRESHOLD_KEY = "somoscotorra.voice.gateThreshold";

export const MIN_THRESHOLD = -80;
export const MAX_THRESHOLD = -20;
export const DEFAULT_THRESHOLD = -50;

export type NoiseSettings = {
  /** Supresión de ruido (RNNoise y puerta) pedida por el usuario. */
  enabled: boolean;
  /** Umbral de la puerta, en dB (entero de −80 a −20). */
  threshold: number;
};

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Sin almacenamiento: el valor vale solo para esta sesión.
  }
}

/** Ajusta al rango; un texto no numérico da el valor por defecto. */
export function parseThreshold(raw: string | null): number {
  if (raw === null || raw.trim() === "") return DEFAULT_THRESHOLD;
  const value = Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_THRESHOLD;
  return clampThreshold(value);
}

export function clampThreshold(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_THRESHOLD;
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, Math.round(value)));
}

/** Preferencias de supresión de ruido: en memoria, persistidas en `localStorage` y observables (patrón de `settingsStore`). */
export class NoiseSettingsStore {
  private current: NoiseSettings;
  private readonly listeners = new Set<() => void>();

  constructor() {
    this.current = {
      enabled: readStorage(NOISE_KEY) !== "off",
      threshold: parseThreshold(readStorage(THRESHOLD_KEY)),
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): NoiseSettings => this.current;

  setEnabled(enabled: boolean): void {
    if (enabled === this.current.enabled) return;
    writeStorage(NOISE_KEY, enabled ? "on" : "off");
    this.set({ ...this.current, enabled });
  }

  setThreshold(threshold: number): void {
    const next = clampThreshold(threshold);
    if (next === this.current.threshold) return;
    writeStorage(THRESHOLD_KEY, String(next));
    this.set({ ...this.current, threshold: next });
  }

  private set(next: NoiseSettings): void {
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }
}

export const noiseSettings = new NoiseSettingsStore();

export function useNoiseSettings(): NoiseSettings {
  return useSyncExternalStore(noiseSettings.subscribe, noiseSettings.getSnapshot);
}
