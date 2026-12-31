import { useEffect, useId, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import {
  adjustable, clipRange, formatTime, moveClip, moveEnd, moveStart, moveZone, STEP_SAMPLES, totalSteps, ZONE_STEPS, zonePosition,
  zonePositions, zoneSize, type Clip,
} from "./clip";
import { cutSound, type OpenedSound } from "./prepareSound";
import { useSoundboardSettings } from "./settings";
import { SAMPLE_RATE } from "./wav";

export const LISTEN_DEAFENED_TEXT = "Estás ensordecido: no puedes escuchar el tramo.";
export const LISTEN_MUTED_TEXT = "El volumen de los sonidos está a 0: no oirás nada al escuchar.";
export const LISTEN_FAILED_TEXT = "Tu navegador no ha podido reproducirlo. Puedes añadirlo igualmente.";

interface Props {
  sound: OpenedSound;
  clip: Clip;
  onChange: (clip: Clip) => void;
  /** Mientras sube: el tramo ya está enviado. */
  busy: boolean;
  /** Id del texto que explica la subida, para describir «Escuchar» mientras no se puede usar. */
  busyReasonId?: string;
  deafened: boolean;
  onPreview: (samples: Float32Array<ArrayBuffer>) => Promise<boolean>;
  onStopPreview: () => void;
}

/** La forma de onda de la zona visible: un pico por columna. Sin contexto 2D no se dibuja y lo demás funciona igual. */
function draw(canvas: HTMLCanvasElement, samples: Float32Array, from: number, span: number): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { width, height } = canvas;
  context.clearRect(0, 0, width, height);
  context.fillStyle = getComputedStyle(canvas).color;
  for (let x = 0; x < width; x++) {
    const start = from + Math.floor((x * span) / width);
    const end = Math.min(samples.length, from + Math.floor(((x + 1) * span) / width));
    if (start >= samples.length) break;
    let peak = 0;
    for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]!));
    const bar = Math.max(1, Math.min(1, peak) * height);
    context.fillRect(x, (height - bar) / 2, 1, bar);
  }
}

interface RangeProps {
  label: string;
  value: number;
  min: number;
  max: number;
  /** El valor en segundos, para quien no ve la posición. */
  text: string;
  disabled: boolean;
  onValue: (value: number) => void;
}

function ClipRange({ label, value, min, max, text, disabled, onValue }: RangeProps) {
  return (
    <label className="clip-range">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        aria-label={label}
        aria-valuetext={text}
        disabled={disabled}
        onChange={(e) => onValue(Number(e.target.value))}
      />
    </label>
  );
}

/**
 * Elegir qué parte del archivo se añade (RF-18) y escucharla antes (RF-19). Todo lo que se hace arrastrando se puede hacer
 * con los deslizadores; la forma de onda es decorativa.
 */
export function ClipSelector({ sound, clip, onChange, busy, busyReasonId, deafened, onPreview, onStopPreview }: Props) {
  const total = totalSteps(sound.samples.length);
  const size = zoneSize(total);
  const canAdjust = adjustable(total);
  const { from, to } = clipRange(clip, sound.samples.length);
  const { volume } = useSoundboardSettings();
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const noteId = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const windowRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; clip: Clip } | null>(null);
  /** Cambia con cada arranque y cada corte: el final de una escucha anterior ya no toca el botón. */
  const run = useRef(0);
  const stopRef = useRef(onStopPreview);

  useEffect(() => {
    stopRef.current = onStopPreview;
  });
  // Cerrar el diálogo o elegir otro archivo (desmonta esta sección) corta la escucha.
  useEffect(() => () => stopRef.current(), []);
  useEffect(() => {
    if (canvasRef.current) draw(canvasRef.current, sound.samples, clip.zone * STEP_SAMPLES, size * STEP_SAMPLES);
  }, [sound, clip.zone, size]);

  function stop() {
    run.current++;
    onStopPreview();
    setPlaying(false);
  }

  function change(next: Clip) {
    if (next.zone === clip.zone && next.start === clip.start && next.end === clip.end) return;
    stop();
    onChange(next);
  }

  const blocked = busy || deafened;
  async function listen() {
    if (blocked) return;
    if (playing) return stop();
    const current = ++run.current;
    setFailed(false);
    setPlaying(true);
    // Dentro del clic, para que el navegador deje arrancar el audio.
    const played = await onPreview(cutSound(sound, clip));
    if (current !== run.current) return;
    setPlaying(false);
    setFailed(!played);
  }

  const draggable = canAdjust && !busy;
  function onPointerDown(event: PointerEvent) {
    if (!draggable || event.button > 0 || drag.current) return;
    drag.current = { pointer: event.pointerId, x: event.clientX, clip };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function onPointerMove(event: PointerEvent) {
    const current = drag.current;
    if (!draggable || current?.pointer !== event.pointerId) return;
    const width = windowRef.current!.parentElement!.getBoundingClientRect().width;
    if (width) change(moveClip(clip, current.clip.start + Math.round(((event.clientX - current.x) / width) * size), total));
  }
  function onPointerEnd(event: PointerEvent) {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  }
  /** El dedo ha pasado a desplazar el diálogo: el tramo vuelve a donde estaba. */
  function onPointerCancel(event: PointerEvent) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    drag.current = null;
    if (draggable) change(current.clip);
  }
  // En `click` y no en `pointerdown`: empezar a desplazar el diálogo con el dedo no mueve el tramo.
  function onWaveClick(event: MouseEvent<HTMLDivElement>) {
    if (!draggable || event.target === windowRef.current) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const point = clip.zone + ((event.clientX - box.left) / box.width) * size;
    change(moveClip(clip, Math.round(point - (clip.end - clip.start) / 2), total));
  }

  const at = (samples: number, spoken = false) => formatTime(samples / SAMPLE_RATE, spoken);
  const stepAt = (step: number) => at(Math.min(step * STEP_SAMPLES, sound.samples.length), true);
  const note = deafened ? LISTEN_DEAFENED_TEXT : failed ? LISTEN_FAILED_TEXT : volume === 0 ? LISTEN_MUTED_TEXT : null;
  // El motivo por el que «Escuchar» no se puede usar, si no se puede.
  const reason = [deafened && noteId, busy && busyReasonId].filter(Boolean).join(" ") || undefined;
  const zoneStart = at(clip.zone * STEP_SAMPLES, true);
  const zoneEnd = stepAt(clip.zone + size);

  return (
    <fieldset className="clip-selector">
      <legend>Tramo que se añade</legend>
      <div className="clip-wave" aria-hidden="true" data-disabled={busy || undefined} onClick={onWaveClick}>
        <canvas ref={canvasRef} width={600} height={64} />
        <div
          ref={windowRef}
          className="clip-window"
          data-fixed={!canAdjust || undefined}
          style={{ left: `${((clip.start - clip.zone) / size) * 100}%`, width: `${((clip.end - clip.start) / size) * 100}%` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={onPointerEnd}
        />
      </div>
      {/* Sin región viva: mover un deslizador ya anuncia su valor. */}
      {/* Siempre en dos líneas: si el texto saltara de una a otra, los deslizadores se moverían al ajustarlos. */}
      <p className="clip-summary">
        <span>De {at(from)} a {at(to)}</span>
        <span className="visually-hidden"> · </span>
        <span>duración: {at(to - from)}</span>
      </p>
      {canAdjust && (
        <>
          <ClipRange label="Inicio" value={clip.start} min={clip.zone} max={clip.zone + size} text={stepAt(clip.start)} disabled={busy} onValue={(v) => change(moveStart(clip, v))} />
          <ClipRange label="Fin" value={clip.end} min={clip.zone} max={clip.zone + size} text={stepAt(clip.end)} disabled={busy} onValue={(v) => change(moveEnd(clip, v, total))} />
          {total > ZONE_STEPS && (
            <ClipRange
              label="Zona del archivo"
              value={zonePosition(clip)}
              min={0}
              max={zonePositions(total)}
              text={`de ${zoneStart} a ${zoneEnd}`}
              disabled={busy}
              onValue={(v) => change(moveZone(clip, v, total))}
            />
          )}
        </>
      )}
      {/* `aria-disabled` y no `disabled`: el foco no se pierde al subir ni al ensordecerse. */}
      <button type="button" className="secondary clip-listen" aria-disabled={blocked || undefined} aria-describedby={reason} onClick={() => void listen()}>
        {playing ? "Detener" : "Escuchar"}
      </button>
      <p className="hint clip-note" id={noteId} role="status">{note}</p>
    </fieldset>
  );
}
