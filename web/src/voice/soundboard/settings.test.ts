import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_VOLUME, ENABLED_KEY, parseVolume, SoundboardSettingsStore, VOLUME_KEY } from "./settings";

afterEach(() => {
  localStorage.clear();
});

describe("Preferencias de los sonidos del panel", () => {
  it("sin nada guardado, encendidos al 50 %", () => {
    expect(new SoundboardSettingsStore().getSnapshot()).toEqual({ enabled: true, volume: 50 });
  });

  it.each([
    ["0", 0], ["100", 100], ["35", 35],
    ["101", DEFAULT_VOLUME], ["-1", DEFAULT_VOLUME], ["12.5", DEFAULT_VOLUME], ["alto", DEFAULT_VOLUME], ["", DEFAULT_VOLUME], ["1e2", DEFAULT_VOLUME],
  ])("el volumen guardado «%s» se lee como %i", (raw, expected) => {
    expect(parseVolume(raw)).toBe(expected);
  });

  it("un interruptor guardado no válido deja los sonidos encendidos", () => {
    localStorage.setItem(ENABLED_KEY, "quizá");
    expect(new SoundboardSettingsStore().getSnapshot().enabled).toBe(true);
  });

  it("el volumen se ajusta a los límites, se redondea y un no número se ignora", () => {
    const store = new SoundboardSettingsStore();
    store.setVolume(150);
    expect(store.getSnapshot().volume).toBe(100);
    store.setVolume(-3);
    expect(store.getSnapshot().volume).toBe(0);
    store.setVolume(33.6);
    expect(store.getSnapshot().volume).toBe(34);
    store.setVolume(Number.NaN);
    expect(store.getSnapshot().volume).toBe(34);
  });

  it("las preferencias sobreviven a una recarga", () => {
    const store = new SoundboardSettingsStore();
    store.setEnabled(false);
    store.setVolume(20);
    expect(localStorage.getItem(ENABLED_KEY)).toBe("off");
    expect(localStorage.getItem(VOLUME_KEY)).toBe("20");
    expect(new SoundboardSettingsStore().getSnapshot()).toEqual({ enabled: false, volume: 20 });
  });

  it("avisa a los suscritos solo cuando algo cambia, y deja de avisar al darse de baja", () => {
    const store = new SoundboardSettingsStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.setEnabled(true);
    store.setVolume(50);
    expect(listener).not.toHaveBeenCalled();
    store.setVolume(60);
    store.setEnabled(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    store.setEnabled(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("con localStorage bloqueado vale para la sesión y no lanza", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("bloqueado"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("bloqueado"); });
    const store = new SoundboardSettingsStore();
    expect(store.getSnapshot()).toEqual({ enabled: true, volume: 50 });
    store.setVolume(10);
    store.setEnabled(false);
    expect(store.getSnapshot()).toEqual({ enabled: false, volume: 10 });
  });
});
