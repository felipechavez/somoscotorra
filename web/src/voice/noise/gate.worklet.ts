import { GATE_PROCESSOR_NAME, NoiseGate, type GateLevelMessage } from "./gate";

// Tipos locales del AudioWorkletGlobalScope: lib.dom no los declara.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(name: string, processor: new (options?: unknown) => AudioWorkletProcessor): void;

type GateMessage = { type: "threshold"; value: number };

const REPORTS_PER_SECOND = 20;

class GateProcessor extends AudioWorkletProcessor {
  private readonly gate: NoiseGate;
  private readonly reportEvery = Math.round(sampleRate / REPORTS_PER_SECOND);
  private elapsed = 0;
  private peak = -Infinity;

  constructor(options?: unknown) {
    super(options);
    const initial = (options as { processorOptions?: { threshold?: number } } | undefined)?.processorOptions?.threshold;
    this.gate = new NoiseGate(sampleRate, typeof initial === "number" ? initial : -50);
    this.port.onmessage = (event: MessageEvent<GateMessage>) => {
      if (event.data?.type === "threshold" && Number.isFinite(event.data.value)) this.gate.setThreshold(event.data.value);
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!input || !output) return true;
    const level = this.gate.process(input, output);
    this.peak = Math.max(this.peak, level);
    this.elapsed += input.length;
    if (this.elapsed >= this.reportEvery) {
      const message: GateLevelMessage = { type: "level", level: this.peak, open: this.gate.isOpen };
      this.port.postMessage(message);
      this.elapsed = 0;
      this.peak = -Infinity;
    }
    return true;
  }
}

registerProcessor(GATE_PROCESSOR_NAME, GateProcessor);
