import { useId, useSyncExternalStore } from "react";
import type { NoiseFilterState, VoiceStatus } from "../controller";
import { MAX_THRESHOLD, MIN_THRESHOLD, noiseSettings, useNoiseSettings } from "./settings";

export const NOISE_FALLBACK_TEXT = "No se pudo activar la supresión de ruido: se usa la del navegador.";
export const NOISE_OFF_HINT = "Con la supresión apagada actúa la del navegador y la sensibilidad no se usa.";

/** Fuente de niveles (la de la llamada o la de la prueba local). */
export interface LevelSource {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => { level: number; open: boolean };
}

/** Interruptor «Supresión de ruido»: el mismo estado en el panel y en Configuración. */
export function NoiseToggle() {
  const id = useId();
  const { enabled } = useNoiseSettings();
  return (
    <div className="field noise-toggle">
      <label htmlFor={id}>
        <input id={id} type="checkbox" checked={enabled} onChange={(e) => noiseSettings.setEnabled(e.target.checked)} />{" "}
        Supresión de ruido
      </label>
    </div>
  );
}

/**
 * Aviso de fallo: solo con la supresión pedida y fallida en una llamada que sigue viva. `pending` (cargando o sin micrófono
 * publicado) y `off` no lo muestran.
 */
export function NoiseFallbackNotice({ noiseFilter, status }: { noiseFilter: NoiseFilterState; status: VoiceStatus }) {
  if (noiseFilter !== "fallback" || status === "disconnected") return null;
  return <p className="voice-notice" role="status" data-testid="noise-fallback">{NOISE_FALLBACK_TEXT}</p>;
}

/** Sensibilidad de entrada (umbral de la puerta), con el valor en decibelios para los lectores de pantalla. */
export function NoiseSensitivity() {
  const id = useId();
  const hintId = useId();
  const { enabled, threshold } = useNoiseSettings();
  return (
    <div className="field noise-sensitivity">
      <label htmlFor={id}>Sensibilidad de entrada</label>
      <div className="noise-slider">
        <input
          id={id}
          type="range"
          min={MIN_THRESHOLD}
          max={MAX_THRESHOLD}
          step={1}
          value={threshold}
          disabled={!enabled}
          aria-valuetext={`${threshold} decibelios`}
          aria-describedby={hintId}
          onChange={(e) => noiseSettings.setThreshold(Number(e.target.value))}
        />
        <output htmlFor={id} className="noise-value">{threshold} dB</output>
      </div>
      <p id={hintId} className="hint">
        {enabled ? "Un valor más alto exige voz más fuerte para abrir la puerta; con −80 dB está siempre abierta." : NOISE_OFF_HINT}
      </p>
    </div>
  );
}

const METER_MIN = -100;

/**
 * Medidor de nivel. No es una región viva: no anuncia cambios. Si se transmite o no lo dice el texto, no solo el color.
 * `mode`: `live` (hay medición), `muted` (sin señal por estar silenciado) o `idle` (nada que medir).
 */
export function NoiseMeter({ source, threshold, mode, idleText }: {
  source: LevelSource; threshold: number; mode: "live" | "muted" | "idle"; idleText?: string;
}) {
  const reading = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const percent = (db: number) => `${Math.max(0, Math.min(100, ((db - METER_MIN) / -METER_MIN) * 100))}%`;
  const live = mode === "live";
  const level = Math.round(reading.level);
  return (
    <div className="noise-meter-wrap">
      <div
        className="noise-meter"
        role="meter"
        aria-label="Nivel de entrada"
        aria-valuemin={METER_MIN}
        aria-valuemax={0}
        aria-valuenow={live ? Math.max(METER_MIN, Math.min(0, level)) : METER_MIN}
        aria-valuetext={live ? `${level} decibelios` : "sin señal"}
        data-open={live && reading.open}
      >
        <span className="noise-meter-fill" style={{ width: live ? percent(reading.level) : "0%" }} />
        <span className="noise-meter-mark" style={{ left: percent(threshold) }} aria-hidden="true" />
      </div>
      <p className="hint noise-meter-text" data-testid="noise-meter-text">
        {mode === "muted"
          ? "Sin señal: estás silenciado."
          : live
            ? `${level} dB · ${reading.open ? "Se transmite" : "No se transmite"}`
            : (idleText ?? "Sin medición.")}
      </p>
    </div>
  );
}
