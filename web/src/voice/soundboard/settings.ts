import { useSyncExternalStore } from "react";

export const ENABLED_KEY = "somoscotorra.voice.soundboard.enabled";
export const VOLUME_KEY = "somoscotorra.voice.soundboard.volume";

/** Un sonido puede llegar a la amplitud máxima: se empieza a la mitad. */
export const DEFAULT_VOLUME = 50;

export type SoundboardSettings = {
  /** Oír los sonidos del panel (solo afecta a quien lo cambia). */
  enabled: boolean;
  /** Volumen de 0 a 100. */
  volume: number;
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

/** Un valor guardado no válido (no numérico, con decimales o fuera de 0 a 100) da el valor por defecto. */
export function parseVolume(raw: string | null): number {
  if (raw === null || !/^\d{1,3}$/.test(raw)) return DEFAULT_VOLUME;
  const value = Number(raw);
  return value <= 100 ? value : DEFAULT_VOLUME;
}

/** Preferencias de los sonidos del panel: en memoria, persistidas en `localStorage` y observables. */
export class SoundboardSettingsStore {
  private current: SoundboardSettings;
  private readonly listeners = new Set<() => void>();

  constructor() {
    this.current = { enabled: readStorage(ENABLED_KEY) !== "off", volume: parseVolume(readStorage(VOLUME_KEY)) };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SoundboardSettings => this.current;

  setEnabled(enabled: boolean): void {
    if (enabled === this.current.enabled) return;
    writeStorage(ENABLED_KEY, enabled ? "on" : "off");
    this.set({ ...this.current, enabled });
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    const next = Math.min(100, Math.max(0, Math.round(volume)));
    if (next === this.current.volume) return;
    writeStorage(VOLUME_KEY, String(next));
    this.set({ ...this.current, volume: next });
  }

  private set(next: SoundboardSettings): void {
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }
}

export const soundboardSettings = new SoundboardSettingsStore();

export function useSoundboardSettings(): SoundboardSettings {
  return useSyncExternalStore(soundboardSettings.subscribe, soundboardSettings.getSnapshot);
}
