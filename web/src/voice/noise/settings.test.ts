import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_THRESHOLD,
  NOISE_KEY,
  NoiseSettingsStore,
  THRESHOLD_KEY,
  clampThreshold,
  parseThreshold,
} from "./settings";

afterEach(() => localStorage.clear());

describe("preferencias de supresión de ruido", () => {
  it("sin nada guardado: activa y umbral -50", () => {
    expect(new NoiseSettingsStore().getSnapshot()).toEqual({ enabled: true, threshold: -50 });
  });

  it("recupera lo guardado al recargar", () => {
    const first = new NoiseSettingsStore();
    first.setEnabled(false);
    first.setThreshold(-35);
    expect(new NoiseSettingsStore().getSnapshot()).toEqual({ enabled: false, threshold: -35 });
  });

  it("un valor distinto de off cuenta como activa", () => {
    localStorage.setItem(NOISE_KEY, "basura");
    expect(new NoiseSettingsStore().getSnapshot().enabled).toBe(true);
  });

  it("ajusta el umbral a los límites y redondea", () => {
    expect(clampThreshold(-100)).toBe(-80);
    expect(clampThreshold(0)).toBe(-20);
    expect(clampThreshold(-42.6)).toBe(-43);
    expect(parseThreshold("-999")).toBe(-80);
    expect(parseThreshold("5")).toBe(-20);
  });

  it("un texto no numérico o vacío da -50", () => {
    expect(parseThreshold("abc")).toBe(DEFAULT_THRESHOLD);
    expect(parseThreshold("")).toBe(DEFAULT_THRESHOLD);
    expect(parseThreshold("NaN")).toBe(DEFAULT_THRESHOLD);
    expect(parseThreshold(null)).toBe(DEFAULT_THRESHOLD);
    localStorage.setItem(THRESHOLD_KEY, "xx");
    expect(new NoiseSettingsStore().getSnapshot().threshold).toBe(-50);
  });

  it("con el almacenamiento bloqueado sigue funcionando en la sesión", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    const store = new NoiseSettingsStore();
    expect(store.getSnapshot()).toEqual({ enabled: true, threshold: -50 });
    store.setEnabled(false);
    store.setThreshold(-30);
    expect(store.getSnapshot()).toEqual({ enabled: false, threshold: -30 });
  });

  it("avisa a los suscriptores solo cuando algo cambia y respeta la baja", () => {
    const store = new NoiseSettingsStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.setEnabled(true); // ya era true
    expect(listener).not.toHaveBeenCalled();
    store.setEnabled(false);
    store.setThreshold(-40);
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    store.setThreshold(-30);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("getSnapshot es estable entre cambios", () => {
    const store = new NoiseSettingsStore();
    const a = store.getSnapshot();
    expect(store.getSnapshot()).toBe(a);
    store.setThreshold(-45);
    expect(store.getSnapshot()).not.toBe(a);
  });
});
