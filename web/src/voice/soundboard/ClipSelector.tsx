import { useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import {
  adjustable, clipRange, formatTime, MAX_STEPS, MIN_STEPS, moveClip, moveStart, setLength, shownSteps, STEP_SAMPLES, totalSteps,
  type Clip,
} from "./clip";
import { cutSound, type OpenedSound } from "./prepareSound";
import { useSoundboardSettings } from "./settings";
import { SAMPLE_RATE } from "./wav";

export const LISTEN_DEAFENED_TEXT = "Estás ensordecido: no puedes escuchar el tramo.";
export const LISTEN_MUTED_TEXT = "El volumen de los sonidos está a 0: no oirás nada al escuchar.";
export const LISTEN_FAILED_TEXT = "Tu navegador no ha podido reproducirlo. Puedes añadirlo igualmente.";

/** Lo mínimo que se ve de un tramo en la forma de onda (igual que en `styles.css`). */
const MIN_WINDOW_PX = 4;
/** Lo que hay que mover para que sea un arrastre y no un toque. El dedo tiembla más que el ratón. */
const DRAG_PX = 3;
const TOUCH_DRAG_PX = 10;
/** Botones de «Inicio», en pasos. */
const NUDGES = [
  { steps: -20, text: "−1 s", action: "retroceder 1 segundo" },
  { steps: -1, text: "−0,05 s", action: "retroceder 0,05 segundos" },
  { steps: 1, text: "+0,05 s", action: "avanzar 0,05 segundos" },
  { steps: 20, text: "+1 s", action: "avanzar 1 segundo" },
];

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

/** La forma de onda del archivo entero: un pico por columna. Sin contexto 2D no se dibuja y lo demás funciona igual. */
function draw(canvas: HTMLCanvasElement, samples: Float32Array): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { width, height } = canvas;
  context.clearRect(0, 0, width, height);
  context.fillStyle = getComputedStyle(canvas).color;
  for (let x = 0; x < width; x++) {
    const start = Math.floor((x * samples.length) / width);
    const end = Math.floor(((x + 1) * samples.length) / width);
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
  const samples = sound.samples.length;
  const total = totalSteps(samples);
  const canAdjust = adjustable(total);
  const { from, to } = clipRange(clip, samples);
  const { volume } = useSoundboardSettings();
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const noteId = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ pointer: number; x: number; clip: Clip; threshold: number; moved: boolean } | null>(null);
  /** El clic que sigue a un arrastre no mueve el tramo. */
  const dragged = useRef(false);
  /** Cambia con cada arranque y cada corte: el final de una escucha anterior ya no toca el botón. */
  const run = useRef(0);
  const stopRef = useRef(onStopPreview);

  useEffect(() => {
    stopRef.current = onStopPreview;
  });
  // Cerrar el diálogo o elegir otro archivo (desmonta esta sección) corta la escucha.
  useEffect(() => () => stopRef.current(), []);
  // Una vez por archivo: mover el tramo no vuelve a recorrer el audio.
  useEffect(() => {
    if (canvasRef.current) draw(canvasRef.current, sound.samples);
  }, [sound]);

  function stop() {
    run.current++;
    onStopPreview();
    setPlaying(false);
  }

  function change(next: Clip) {
    if (next.start === clip.start && next.length === clip.length) return;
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
  const waveBox = (element: Element) => element.closest(".clip-wave")!.getBoundingClientRect();
  function onPointerDown(event: PointerEvent) {
    if (!draggable || event.button > 0 || drag.current) return;
    const threshold = event.pointerType === "touch" ? TOUCH_DRAG_PX : DRAG_PX;
    drag.current = { pointer: event.pointerId, x: event.clientX, clip, threshold, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function onPointerMove(event: PointerEvent) {
    const current = drag.current;
    if (!draggable || current?.pointer !== event.pointerId) return;
    const { width } = waveBox(event.currentTarget);
    let moved = event.clientX - current.x;
    if (!width || (!current.moved && Math.abs(moved) < current.threshold)) return;
    if (!current.moved) {
      // Se cuenta desde donde se supera el umbral: así el tramo no da un salto al empezar.
      current.x += Math.sign(moved) * current.threshold;
      moved = event.clientX - current.x;
      current.moved = dragged.current = true;
    }
    const steps = Math.round(((moved / width) * samples) / STEP_SAMPLES);
    change(moveClip(current.clip, current.clip.start + steps, total));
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
    const afterDrag = dragged.current;
    dragged.current = false;
    if (!draggable || afterDrag) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const x = event.clientX - box.left;
    // Cuenta lo que se ve del tramo, no la franja para agarrarlo, que puede ser mucho más ancha.
    const half = Math.max(MIN_WINDOW_PX, ((to - from) / samples) * box.width) / 2;
    if (Math.abs(x - ((from + to) / 2 / samples) * box.width) <= half) return;
    const point = ((x / box.width) * samples) / STEP_SAMPLES;
    change(moveClip(clip, Math.round(point - shownSteps(clip, total) / 2), total));
  }

  const at = (value: number, spoken = false) => formatTime(value / SAMPLE_RATE, spoken);
  const note = deafened ? LISTEN_DEAFENED_TEXT : failed ? LISTEN_FAILED_TEXT : volume === 0 ? LISTEN_MUTED_TEXT : null;
  // El motivo por el que «Escuchar» no se puede usar, si no se puede.
  const reason = [deafened && noteId, busy && busyReasonId].filter(Boolean).join(" ") || undefined;
  // Por CSSOM (la CSP lo admite): `styles.css` calcula con esto el tramo visible y la franja para agarrarlo.
  const position = {
    "--clip-center": `${((from + to) / 2 / samples) * 100}%`,
    "--clip-size": `${((to - from) / samples) * 100}%`,
  } as CSSProperties;

  return (
    <fieldset className="clip-selector">
      <legend>Tramo que se añade</legend>
      <div
        className="clip-wave"
        aria-hidden="true"
        data-disabled={busy || undefined}
        data-fixed={!canAdjust || undefined}
        style={position}
        onPointerDownCapture={() => (dragged.current = false)}
        onClick={onWaveClick}
      >
        <canvas ref={canvasRef} width={600} height={64} />
        <div className="clip-window" />
        <div
          className="clip-grab"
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
          <ClipRange label="Inicio" value={clip.start} min={0} max={total - MIN_STEPS} text={at(from, true)} disabled={busy} onValue={(v) => change(moveStart(clip, v, total))} />
          <div className="clip-nudges">
            {NUDGES.map(({ steps, text, action }) => (
              <button
                key={steps}
                type="button"
                className="secondary"
                // Lleva el texto que se ve, para quien maneja el botón por voz.
                aria-label={`Inicio: ${action} (${text})`}
                aria-disabled={busy || undefined}
                onClick={() => !busy && change(moveStart(clip, clip.start + steps, total))}
              >
                {text}
              </button>
            ))}
          </div>
          <ClipRange label="Duración" value={shownSteps(clip, total)} min={MIN_STEPS} max={Math.min(MAX_STEPS, total)} text={at(to - from, true)} disabled={busy} onValue={(v) => change(setLength(clip, v, total))} />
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
