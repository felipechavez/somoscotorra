import { describe, expect, it } from "vitest";
import { GATE_FLOOR_DB, NoiseGate, levelDb } from "./gate";

const SR = 48_000;
const BLOCK = 128;

/** Bloque con amplitud constante `amp` (RMS = amp). */
function block(amp: number): Float32Array {
  return new Float32Array(BLOCK).fill(amp);
}

const dbToAmp = (db: number) => 10 ** (db / 20);

/** Alimenta `ms` milisegundos de un nivel y devuelve las muestras de salida. */
function feed(gate: NoiseGate, db: number | null, ms: number): Float32Array {
  const blocks = Math.round((ms / 1000) * SR / BLOCK);
  const out = new Float32Array(blocks * BLOCK);
  const amp = db === null ? 0 : dbToAmp(db);
  for (let b = 0; b < blocks; b += 1) {
    const o = new Float32Array(BLOCK);
    gate.process(block(amp), o);
    out.set(o, b * BLOCK);
  }
  return out;
}

describe("nivel", () => {
  it("mide el RMS en dB y el silencio queda en el suelo", () => {
    expect(levelDb(block(0.1))).toBeCloseTo(-20, 5);
    expect(levelDb(block(0))).toBe(GATE_FLOOR_DB);
    expect(levelDb(new Float32Array(0))).toBe(GATE_FLOOR_DB);
  });
});

describe("puerta de ruido", () => {
  it("abre cuando el nivel supera el umbral y llega a ganancia plena en unos 5 ms", () => {
    const gate = new NoiseGate(SR, -50);
    expect(gate.isOpen).toBe(false);
    const out = feed(gate, -30, 20);
    expect(gate.isOpen).toBe(true);
    const full = dbToAmp(-30);
    expect(out[out.length - 1]).toBeCloseTo(full, 6);
    // Aún rampa durante los primeros ~5 ms (240 muestras): la primera muestra es casi cero.
    expect(Math.abs(out[0] ?? 1)).toBeLessThan(full * 0.01);
  });

  it("no abre con un nivel por debajo del umbral", () => {
    const gate = new NoiseGate(SR, -50);
    const out = feed(gate, -60, 100);
    expect(gate.isOpen).toBe(false);
    expect(Math.max(...out.map(Math.abs))).toBe(0);
  });

  it("histéresis: entre umbral y umbral-6 dB sigue abierta sin cerrar nunca", () => {
    const gate = new NoiseGate(SR, -50);
    feed(gate, -30, 50);
    feed(gate, -54, 2000); // dentro de los 6 dB de histéresis
    expect(gate.isOpen).toBe(true);
  });

  it("una pausa inferior a 200 ms no la cierra", () => {
    const gate = new NoiseGate(SR, -50);
    feed(gate, -30, 50);
    feed(gate, -70, 150);
    expect(gate.isOpen).toBe(true);
    feed(gate, -30, 20);
    feed(gate, -70, 150);
    expect(gate.isOpen).toBe(true);
  });

  it("cierra tras 200 ms por debajo del umbral menos 6 dB", () => {
    const gate = new NoiseGate(SR, -50);
    feed(gate, -30, 50);
    feed(gate, -70, 250);
    expect(gate.isOpen).toBe(false);
  });

  it("la rampa de cierre no tiene saltos bruscos entre muestras", () => {
    const gate = new NoiseGate(SR, -50);
    const amp = 0.01; // -40 dB: abre con -50 y cierra al subir el umbral a -20
    const o = new Float32Array(BLOCK);
    const input = block(amp);
    // Abrir del todo con entrada fuerte.
    for (let i = 0; i < 100; i += 1) gate.process(input, o);
    gate.setThreshold(-20); // -40 dB queda por debajo de umbral-6 (-26) -> cierra tras la retención
    let prev = o[BLOCK - 1] ?? 0;
    let maxStep = 0;
    let last = prev;
    for (let i = 0; i < 400; i += 1) {
      gate.process(input, o);
      for (let j = 0; j < BLOCK; j += 1) {
        const v = o[j] ?? 0;
        maxStep = Math.max(maxStep, Math.abs(v - prev));
        prev = v;
      }
      last = o[BLOCK - 1] ?? 0;
    }
    // Paso máximo por muestra: amplitud / muestras de la rampa de cierre (150 ms) con margen.
    expect(maxStep).toBeLessThanOrEqual(amp / (0.15 * SR) + 1e-6);
    expect(last).toBe(0);
  });

  it("el umbral cambia en marcha sin recrear la puerta", () => {
    const gate = new NoiseGate(SR, -50);
    feed(gate, -40, 50);
    expect(gate.isOpen).toBe(true);
    gate.setThreshold(-20);
    feed(gate, -40, 300);
    expect(gate.isOpen).toBe(false);
    gate.setThreshold(-60);
    feed(gate, -40, 50);
    expect(gate.isOpen).toBe(true);
  });

  it("con -80 dB está siempre abierta, incluso en silencio", () => {
    const gate = new NoiseGate(SR, -80);
    expect(gate.isOpen).toBe(true);
    feed(gate, null, 1000);
    expect(gate.isOpen).toBe(true);
    const out = feed(gate, -90, 100);
    expect(out[out.length - 1]).toBeCloseTo(dbToAmp(-90), 8);
  });

  it("process devuelve el nivel medido y admite entrada y salida en el mismo búfer", () => {
    const gate = new NoiseGate(SR, -50);
    const buf = block(0.1);
    expect(gate.process(buf, buf)).toBeCloseTo(-20, 5);
  });
});
