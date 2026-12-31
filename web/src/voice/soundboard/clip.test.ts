import { describe, expect, it } from "vitest";
import {
  adjustable, clipRange, formatTime, initialClip, MAX_STEPS, MIN_STEPS, moveClip, moveEnd, moveStart, moveZone, STEP_SAMPLES,
  totalSteps, zonePosition, zonePositions, zoneSize, type Clip,
} from "./clip";

const seconds = (s: number) => s * 48_000;
const clip = (start: number, end: number, zone = 0): Clip => ({ zone, start, end });

describe("reglas del tramo", () => {
  it.each([
    [seconds(7), 100],
    [seconds(5), 100],
    [seconds(1), 20],
    [1, 1],
  ])("el inicial de %i muestras son sus 5 primeros segundos o el archivo entero", (samples, end) => {
    const initial = initialClip(totalSteps(samples));
    expect(initial).toEqual(clip(0, end));
    expect(clipRange(initial, samples)).toEqual({ from: 0, to: Math.min(samples, seconds(5)) });
  });

  it("de 0,1 s o menos no hay nada que ajustar", () => {
    expect(adjustable(totalSteps(4_800))).toBe(false);
    expect(adjustable(totalSteps(1))).toBe(false);
    expect(adjustable(totalSteps(4_801))).toBe(true);
  });

  it("dura entre 0,1 y 5 s: un extremo se detiene junto al otro y lo arrastra al alejarse más de 5 s", () => {
    expect(moveStart(clip(10, 50), 49)).toEqual(clip(48, 50));
    expect(moveStart(clip(10, 50), 80)).toEqual(clip(50 - MIN_STEPS, 50));
    expect(moveEnd(clip(10, 50), 0, 300)).toEqual(clip(10, 10 + MIN_STEPS));
    expect(moveEnd(clip(0, 100), 120, 300)).toEqual(clip(20, 120));
    expect(moveStart(clip(40, 140), 30)).toEqual(clip(30, 130));
    expect(moveEnd(clip(0, 40), 90, 300)).toEqual(clip(0, 90));
    expect(moveStart(clip(40, 80), -5)).toEqual(clip(0, 80));
    expect(moveEnd(clip(0, 40), 900, 120)).toEqual(clip(20, 120));
  });

  it("entero no cambia de duración y se detiene en los bordes de la zona", () => {
    expect(moveClip(clip(20, 60), 30, 300)).toEqual(clip(30, 70));
    expect(moveClip(clip(20, 60), -8, 300)).toEqual(clip(0, 40));
    expect(moveClip(clip(20, 60), 999, 300)).toEqual(clip(260, 300));
    expect(moveClip(clip(120, 160, 100), 0, 1_000)).toEqual(clip(100, 140, 100));
    expect(moveClip(clip(120, 160, 100), 999, 1_000)).toEqual(clip(360, 400, 100));
  });

  it("la zona lleva el tramo consigo y llega justo al final aunque no sea un segundo entero", () => {
    const total = totalSteps(seconds(20) + 100); // 401 pasos: el último, parcial
    expect(total).toBe(401);
    expect(zonePositions(total)).toBe(6);
    const start = clip(10, 60);
    expect(moveZone(start, 1, total)).toEqual(clip(30, 80, 20));
    const last = moveZone(start, 6, total);
    expect(last).toEqual(clip(111, 161, 101));
    expect(zonePosition(last)).toBe(6);
    expect(last.zone + zoneSize(total)).toBe(total);
    expect(moveZone(last, 0, total)).toEqual(start);
  });

  it("el último paso es parcial: «Fin» llega al final exacto y el tramo dura hasta un paso menos", () => {
    const samples = seconds(7) + 100;
    const total = totalSteps(samples);
    const end = moveEnd(clip(0, 100), total, total);
    expect(end.end).toBe(total);
    const { from, to } = clipRange(end, samples);
    expect(to).toBe(samples);
    expect(to - from).toBe((MAX_STEPS - 1) * STEP_SAMPLES + 100);
  });

  it("ningún tramo pasa de 240 000 muestras, muevas lo que muevas", () => {
    const samples = seconds(40) + 7;
    const total = totalSteps(samples);
    let current = initialClip(total);
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let i = 0; i < 5_000; i++) {
      const value = random(total + 40) - 20;
      const move = random(4);
      current =
        move === 0 ? moveStart(current, value)
        : move === 1 ? moveEnd(current, value, total)
        : move === 2 ? moveClip(current, value, total)
        : moveZone(current, random(zonePositions(total) + 1), total);
      const { from, to } = clipRange(current, samples);
      expect(to - from).toBeGreaterThan(0);
      expect(to - from).toBeLessThanOrEqual(240_000);
      expect(current.start).toBeGreaterThanOrEqual(current.zone);
      expect(current.end).toBeLessThanOrEqual(current.zone + zoneSize(total));
      expect(current.end - current.start).toBeGreaterThanOrEqual(MIN_STEPS);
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
