import { describe, expect, it } from "vitest";
import {
  adjustable, clipRange, formatTime, initialClip, MAX_STEPS, MIN_STEPS, moveClip, moveStart, setLength, shownSteps, STEP_SAMPLES,
  totalSteps, type Clip,
} from "./clip";

const seconds = (s: number) => s * 48_000;
const clip = (start: number, length: number): Clip => ({ start, length });

describe("reglas del tramo", () => {
  it.each([
    [seconds(7), 100],
    [seconds(5), 100],
    [seconds(1), 20],
    [1, 1],
  ])("el inicial de %i muestras son sus 5 primeros segundos o el archivo entero", (samples, length) => {
    const initial = initialClip(totalSteps(samples));
    expect(initial).toEqual(clip(0, length));
    expect(clipRange(initial, samples)).toEqual({ from: 0, to: Math.min(samples, seconds(5)) });
  });

  it("de 0,1 s o menos no hay nada que ajustar", () => {
    expect(adjustable(totalSteps(4_800))).toBe(false);
    expect(adjustable(totalSteps(1))).toBe(false);
    expect(adjustable(totalSteps(4_801))).toBe(true);
  });

  it("«Inicio» recorre el archivo entero, hasta 0,1 s del final, y conserva la duración", () => {
    const total = totalSteps(seconds(240));
    expect(moveStart(clip(0, 60), 2_607, total)).toEqual(clip(2_607, 60));
    expect(moveStart(clip(10, 60), -5, total)).toEqual(clip(0, 60));
    expect(moveStart(clip(10, 60), 999_999, total)).toEqual(clip(total - MIN_STEPS, 60));
  });

  it("cerca del final el tramo se acorta y al volver atrás recupera la duración elegida", () => {
    const total = 200;
    const atEnd = moveStart(clip(0, 80), 170, total);
    expect(shownSteps(atEnd, total)).toBe(30);
    expect(clipRange(atEnd, seconds(10))).toEqual({ from: 170 * STEP_SAMPLES, to: seconds(10) });
    expect(shownSteps(moveStart(atEnd, 100, total), total)).toBe(80);
  });

  it("«Duración» va de 0,1 a 5 s sin mover el inicio y se detiene en el final del archivo", () => {
    expect(setLength(clip(10, 50), 0, 1_000)).toEqual(clip(10, MIN_STEPS));
    expect(setLength(clip(10, 50), 500, 1_000)).toEqual(clip(10, MAX_STEPS));
    expect(setLength(clip(170, 20), 100, 200)).toEqual(clip(170, 30));
    // Si lo que se ve no cambia, la duración elegida no se pierde.
    expect(setLength(clip(170, 80), 100, 200)).toEqual(clip(170, 80));
  });

  it("un archivo de menos de 5 s se recorta por los dos lados", () => {
    const total = totalSteps(seconds(3));
    const cut = setLength(moveStart(initialClip(total), 10, total), 20, total);
    expect(clipRange(cut, seconds(3))).toEqual({ from: seconds(0.5), to: seconds(1.5) });
  });

  it("entero se mueve con la duración que se ve y se detiene en los bordes; sin moverse, queda como estaba", () => {
    expect(moveClip(clip(20, 40), 30, 300)).toEqual(clip(30, 40));
    expect(moveClip(clip(20, 40), -8, 300)).toEqual(clip(0, 40));
    expect(moveClip(clip(20, 40), 999, 300)).toEqual(clip(260, 40));
    expect(moveClip(clip(280, 80), 100, 300)).toEqual(clip(100, 20));
    expect(moveClip(clip(280, 80), 280, 300)).toEqual(clip(280, 80));
  });

  it("el último paso es parcial: el tramo llega al final exacto y dura hasta un paso menos", () => {
    const samples = seconds(7) + 100;
    const total = totalSteps(samples);
    const end = moveClip(initialClip(total), total, total);
    const { from, to } = clipRange(end, samples);
    expect(to).toBe(samples);
    expect(to - from).toBe((MAX_STEPS - 1) * STEP_SAMPLES + 100);
  });

  it("ningún tramo pasa de 240 000 muestras ni se sale del archivo, muevas lo que muevas", () => {
    const samples = seconds(40) + 7;
    const total = totalSteps(samples);
    let current = initialClip(total);
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let i = 0; i < 5_000; i++) {
      const value = random(total + 40) - 20;
      const move = [moveStart, setLength, moveClip][random(3)]!;
      current = move(current, value, total);
      const { from, to } = clipRange(current, samples);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeLessThanOrEqual(samples);
      expect(to - from).toBeGreaterThan(0);
      expect(to - from).toBeLessThanOrEqual(240_000);
      expect(current.length).toBeGreaterThanOrEqual(MIN_STEPS);
      expect(current.length).toBeLessThanOrEqual(MAX_STEPS);
    }
  });

  it.each([
    [0, "0 s", "0 segundos"],
    [1, "1 s", "1 segundo"],
    [2.55, "2,55 s", "2,55 segundos"],
    [60, "1 min 0 s", "1 minuto y 0 segundos"],
    [754.5, "12 min 34,5 s", "12 minutos y 34,5 segundos"],
  ])("%s segundos se leen «%s»", (value, short, spoken) => {
    expect(formatTime(value)).toBe(short);
    expect(formatTime(value, true)).toBe(spoken);
  });
});
