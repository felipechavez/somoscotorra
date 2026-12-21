/**
 * Carga diferida de la librería de RNNoise y de sus archivos. Solo se importa desde `defaultDeps()`, para que el worklet
 * y el `.wasm` no se descarguen si la supresión no se va a usar. Las URL son archivos de `/assets/` del mismo origen
 * (la CSP de producción no admite `data:` ni `blob:`).
 */
import gateWorkletUrl from "./gate.worklet.ts?worker&url";
import rnnoiseWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import rnnoiseWorkletUrl from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import { RnnoiseWorkletNode, loadRnnoise } from "@sapphi-red/web-noise-suppressor";

export { RnnoiseWorkletNode, gateWorkletUrl, loadRnnoise, rnnoiseSimdWasmUrl, rnnoiseWasmUrl, rnnoiseWorkletUrl };
