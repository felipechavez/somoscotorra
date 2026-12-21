import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NOISE_FALLBACK_TEXT, NoiseFallbackNotice, NoiseMeter, NoiseSensitivity, NoiseToggle, type LevelSource } from "./NoiseControls";
import { noiseSettings } from "./settings";

afterEach(() => {
  cleanup();
  noiseSettings.setEnabled(true);
  noiseSettings.setThreshold(-50);
  localStorage.clear();
});

const source = (level: number, open: boolean): LevelSource => {
  const snapshot = { level, open };
  return { subscribe: () => () => undefined, getSnapshot: () => snapshot };
};

describe("NoiseToggle y NoiseSensitivity", () => {
  it("el interruptor refleja y cambia la preferencia; dos copias a la vez siguen sincronizadas", () => {
    render(<><NoiseToggle /><NoiseToggle /></>);
    const [a, b] = screen.getAllByLabelText("Supresión de ruido") as HTMLInputElement[];
    expect(a!.checked && b!.checked).toBe(true);
    fireEvent.click(a!);
    expect(a!.checked || b!.checked).toBe(false);
  });

  it("los id no se repiten con varias copias visibles", () => {
    render(<><NoiseToggle /><NoiseToggle /><NoiseSensitivity /><NoiseSensitivity /></>);
    const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("la sensibilidad anuncia el valor en decibelios, se usa con el teclado y se deshabilita con la supresión apagada", () => {
    render(<NoiseSensitivity />);
    const slider = screen.getByLabelText("Sensibilidad de entrada") as HTMLInputElement;
    expect(slider.getAttribute("aria-valuetext")).toBe("-50 decibelios");
    expect(slider.min).toBe("-80");
    expect(slider.max).toBe("-20");
    fireEvent.change(slider, { target: { value: "-30" } });
    expect(noiseSettings.getSnapshot().threshold).toBe(-30);
    expect(screen.getByText("-30 dB")).toBeTruthy();
    act(() => noiseSettings.setEnabled(false));
    expect(slider.disabled).toBe(true);
  });

  it("con la supresión apagada, el control está deshabilitado y se explica", async () => {
    noiseSettings.setEnabled(false);
    render(<NoiseSensitivity />);
    expect((screen.getByLabelText("Sensibilidad de entrada") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/actúa la del navegador/)).toBeTruthy();
  });
});

describe("NoiseFallbackNotice", () => {
  it("solo avisa con fallback y la llamada viva", () => {
    const { rerender } = render(<NoiseFallbackNotice noiseFilter="fallback" status="connected" />);
    expect(screen.getByRole("status").textContent).toBe(NOISE_FALLBACK_TEXT);
    for (const [state, status] of [["pending", "connected"], ["off", "connected"], ["active", "connected"], ["fallback", "disconnected"]] as const) {
      rerender(<NoiseFallbackNotice noiseFilter={state} status={status} />);
      expect(screen.queryByRole("status")).toBeNull();
    }
  });
});

describe("NoiseMeter", () => {
  it("no es una región viva y dice con texto si se transmite", () => {
    const { container, rerender } = render(<NoiseMeter source={source(-30, true)} threshold={-50} mode="live" />);
    expect(container.querySelector("[aria-live]")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("noise-meter-text").textContent).toBe("-30 dB · Se transmite");
    rerender(<NoiseMeter source={source(-70, false)} threshold={-50} mode="live" />);
    expect(screen.getByTestId("noise-meter-text").textContent).toBe("-70 dB · No se transmite");
    expect(screen.getByRole("meter").getAttribute("aria-valuetext")).toBe("-70 decibelios");
  });

  it("silenciado indica que no hay señal y sin medición lo dice", () => {
    const { rerender } = render(<NoiseMeter source={source(-30, true)} threshold={-50} mode="muted" />);
    expect(screen.getByTestId("noise-meter-text").textContent).toMatch(/silenciado/);
    expect(screen.getByRole("meter").getAttribute("aria-valuetext")).toBe("sin señal");
    rerender(<NoiseMeter source={source(-30, true)} threshold={-50} mode="idle" idleText="Nada que medir." />);
    expect(screen.getByTestId("noise-meter-text").textContent).toBe("Nada que medir.");
  });

  it("marca el umbral en su posición", () => {
    const { container } = render(<NoiseMeter source={source(-30, true)} threshold={-50} mode="live" />);
    expect((container.querySelector(".noise-meter-mark") as HTMLElement).style.left).toBe("50%");
  });
});
