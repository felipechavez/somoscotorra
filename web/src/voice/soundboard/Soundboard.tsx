import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { soundsApi } from "../../api/client";
import { ApiError } from "../../api/errors";
import { hasRole, type Sound, type SoundList } from "../../api/types";
import { Alert } from "../../components/Alert";
import { ConfirmDialog } from "../../components/Dialogs";
import { SoundboardIcon, SpeakerIcon, TrashIcon } from "../../components/icons";
import { useAnchoredPosition } from "../../components/useAnchoredPosition";
import { useLoad, type Loaded } from "../../hooks";
import { ServersContext } from "../../pages/ServersContext";
import { useRealtimeEvent } from "../../realtime/RealtimeContext";
import type { VoiceSession } from "../controller";
import { AddSoundDialog } from "./AddSoundDialog";
import type { Playback, PlaybackSource } from "./playback";
import { soundboardSettings, useSoundboardSettings } from "./settings";
import type { Uploads } from "./useUploads";

export const E2EE_SOUNDS_TEXT = "Los sonidos no van cifrados: el servidor sabe cuál se pulsa y cuándo.";
export const DEAFENED_TEXT = "Estás ensordecido: no oyes los sonidos ni puedes reproducirlos.";
export const MUTED_BY_MOD_TEXT = "Un moderador te ha silenciado: oyes los sonidos, pero no puedes reproducirlos.";
export const DISABLED_TEXT = "Has apagado los sonidos: no los oyes ni puedes reproducirlos.";
export const NOT_CONNECTED_TEXT = "Los sonidos estarán disponibles al recuperar la conexión.";
export const ROLE_LOST_TEXT = "Ya no eres administrador de este servidor: no puedes añadir ni quitar sonidos.";
export const UPLOAD_PENDING_TEXT = "Se está subiendo un sonido: espera a que termine para añadir otro.";
const fullText = (max: number) => `El servidor ya tiene el máximo de ${max} sonidos. Quita uno para añadir otro.`;

interface Props {
  session: VoiceSession;
  /** Silencio de moderador: se oye, pero no se puede pulsar. */
  serverMuted: boolean;
  /** Dentro del gesto de pulsar: deja sonar el audio si el navegador lo tenía suspendido. */
  onPress: () => void;
  /** La escucha local del alta: el reproductor vive en `VoicePanel`. */
  onPreview: (samples: Float32Array<ArrayBuffer>) => Promise<boolean>;
  onStopPreview: () => void;
  /** Qué suena en este equipo, para rellenar el borde de su botón. */
  playing: PlaybackSource;
  /** Viene de arriba porque este componente se vuelve a montar con una subida en curso (ver `useUploads`). */
  uploads: Uploads;
}

/** Botón «Sonidos» de la barra de la llamada y su panel flotante. */
export function Soundboard({ session, serverMuted, onPress, onPreview, onStopPreview, playing, uploads }: Props) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="dock-btn dock-sounds ghost"
        aria-label="Sonidos"
        title="Sonidos"
        aria-haspopup="dialog"
        aria-expanded={open}
        // Con el panel abierto sigue activo aunque se corte la conexión: hace falta para cerrarlo y devolverle el foco.
        disabled={session.status !== "connected" && !open}
        onClick={() => {
          uploads.forget();
          setOpen(!open);
        }}
      >
        <SoundboardIcon />
        <span className="visually-hidden">Sonidos</span>
      </button>
      {open &&
        createPortal(
          <SoundboardSurface
            session={session}
            serverMuted={serverMuted}
            onPress={onPress}
            onPreview={onPreview}
            onStopPreview={onStopPreview}
            playing={playing}
            anchorRef={buttonRef}
            onClose={() => setOpen(false)}
            uploads={uploads}
          />,
          document.body,
        )}
    </>
  );
}

type SurfaceProps = Props & { anchorRef: RefObject<HTMLButtonElement | null>; onClose: () => void };
type Dialog = { kind: "add" } | { kind: "delete"; sound: Sound };
/** `data-focus` del control del panel al que vuelve el foco; sin él, o si ya no está, al interruptor. */
type FocusTarget = string | null;

/**
 * Lo que se ve con «Sonidos» abierto: el panel o uno de sus diálogos, nunca los dos (así Escape o un clic no cierran dos
 * cosas). La lista vive aquí para que el panel vuelva ya cargado.
 */
function SoundboardSurface(props: SurfaceProps) {
  const { serverId } = props.session;
  // El servidor de la llamada, que puede no ser el que se está viendo.
  const role = useContext(ServersContext)?.servers.find((s) => s.id === serverId)?.role;
  const canManage = !!role && hasRole(role, "Admin");
  const list = useLoad(() => soundsApi.list(serverId), serverId);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [removing, setRemoving] = useState(false);
  const [roleLost, setRoleLost] = useState(false);
  const [focus, setFocus] = useState<FocusTarget>(null);

  useRealtimeEvent("SoundsChanged", (event) => {
    if (event.serverId === serverId) list.reload();
  });
  // Tras una reconexión pudieron perderse cambios.
  useRealtimeEvent("Ready", () => list.reload());
  const { settled } = props.uploads;
  const reload = list.reload;
  const seen = useRef(settled);
  useEffect(() => {
    if (seen.current === settled) return;
    seen.current = settled;
    reload();
  }, [settled, reload]);

  // Sin el rol (o sin nada que quitar), la gestión se cierra sola.
  if (!canManage && (dialog || removing)) {
    setDialog(null);
    setRemoving(false);
    setRoleLost(true);
    setFocus(null);
  } else if (removing && list.data && !list.data.sounds.length) {
    setRemoving(false);
  }

  if (dialog?.kind === "add") {
    return (
      <AddSoundDialog
        upload={props.uploads.start}
        deafened={props.session.deafened}
        onPreview={props.onPreview}
        onStopPreview={props.onStopPreview}
        onAdded={() => {
          setRemoving(false);
          setDialog(null);
        }}
        onClose={() => setDialog(null)}
      />
    );
  }
  if (dialog?.kind === "delete") {
    const { sound } = dialog;
    return (
      <ConfirmDialog
        key={sound.id}
        title="Quitar sonido"
        message={`¿Quitar «${sound.name}»? Dejará de estar disponible para todo el servidor.`}
        confirmLabel="Quitar"
        onConfirm={async () => {
          try {
            await soundsApi.remove(serverId, sound.id);
          } catch (failure) {
            list.reload();
            throw failure;
          }
          list.setData((data) => data && { ...data, sounds: data.sounds.filter((s) => s.id !== sound.id) });
          setFocus("remove-toggle");
        }}
        // Si se canceló mientras se borraba, el cierre que llega al terminar no debe cerrar otro diálogo.
        onClose={() => setDialog((current) => (current === dialog ? null : current))}
      />
    );
  }
  return (
    <SoundboardPanel
      {...props}
      list={list}
      canManage={canManage}
      roleLost={roleLost && !canManage}
      removing={removing}
      focus={focus}
      onAdd={() => {
        setFocus("add");
        setDialog({ kind: "add" });
      }}
      onToggleRemoving={() => setRemoving(!removing)}
      onRemove={(sound) => {
        setFocus(`sound-${sound.id}`);
        setDialog({ kind: "delete", sound });
      }}
    />
  );
}

interface PanelProps extends SurfaceProps {
  list: Loaded<SoundList>;
  canManage: boolean;
  roleLost: boolean;
  removing: boolean;
  focus: FocusTarget;
  onAdd: () => void;
  onToggleRemoving: () => void;
  onRemove: (sound: Sound) => void;
}

function SoundboardPanel({
  session, serverMuted, onPress, anchorRef, onClose, uploads, list, canManage, roleLost, removing, focus, onAdd, onToggleRemoving, onRemove,
  playing: source,
}: PanelProps) {
  const { serverId } = session;
  const panelRef = useRef<HTMLDivElement>(null);
  const switchRef = useRef<HTMLInputElement>(null);
  const { enabled, volume } = useSoundboardSettings();
  const playing = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [error, setError] = useState<string | null>(null);
  const fullId = useId();

  useAnchoredPosition(true, anchorRef, panelRef, { minWidth: 288, maxHeight: 420 });

  const initialFocus = useRef(focus);
  useEffect(() => {
    const target = initialFocus.current && panelRef.current?.querySelector<HTMLElement>(`[data-focus="${initialFocus.current}"]`);
    (target || switchRef.current)?.focus();
  }, []);
  // Un sonido borrado o un botón que desaparece con el foco lo dejarían en la página: se lleva a un control que sigue.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || last.isConnected || document.activeElement !== document.body) return;
    (panelRef.current?.querySelector<HTMLElement>('[data-focus="remove-toggle"]') ?? switchRef.current)?.focus();
  });

  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    function outside(event: Event) {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !anchorRef.current?.contains(target)) closeRef.current();
    }
    // En el documento y no en el panel: si el botón con el foco se deshabilita, el foco cae en la página.
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Escape de un diálogo abierto por encima: no es para este panel.
      const dialog = (event.target as Element).closest?.('[role="dialog"]');
      if (dialog && dialog !== panelRef.current) return;
      event.preventDefault();
      closeRef.current();
      anchorRef.current?.focus();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [anchorRef]);

  /** El panel está al final del documento: al salir de él con el tabulador, el foco vuelve a su botón. */
  function onTab(event: KeyboardEvent) {
    if (event.key !== "Tab") return;
    const focusable = [...panelRef.current!.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")];
    const edge = event.shiftKey ? focusable[0] : focusable.at(-1);
    if (focusable.length && event.target !== edge && event.target !== panelRef.current) return;
    if (!event.shiftKey && event.target === panelRef.current) return;
    event.preventDefault();
    anchorRef.current?.focus();
  }

  const blocked =
    session.status !== "connected" ? NOT_CONNECTED_TEXT
    : !enabled ? DISABLED_TEXT
    : session.deafened ? DEAFENED_TEXT
    : serverMuted ? MUTED_BY_MOD_TEXT
    : null;

  async function play(sound: Sound) {
    onPress();
    setError(null);
    try {
      await soundsApi.play(serverId, sound.id);
    } catch (failure) {
      // El motivo lo dice la API (403, 409 y 429 traen cada uno el suyo).
      setError(failure instanceof Error ? failure.message : "No se pudo reproducir el sonido.");
      if (failure instanceof ApiError && failure.status === 404) list.reload();
    }
  }

  const sounds = list.data?.sounds;
  const max = list.data?.max ?? 0;
  const full = !!sounds && sounds.length >= max;
  const addBlocked = uploads.pending ? UPLOAD_PENDING_TEXT : full ? fullText(max) : null;
  return (
    <div ref={panelRef} className="soundboard" role="dialog" aria-label="Sonidos" tabIndex={-1} onKeyDown={onTab} onFocus={(e) => (focused.current = e.target)}>
      <div className="soundboard-head">
        <h2>Sonidos</h2>
        <label className="soundboard-switch">
          <input ref={switchRef} type="checkbox" role="switch" checked={enabled} onChange={(e) => soundboardSettings.setEnabled(e.target.checked)} />
          Oír los sonidos
        </label>
      </div>
      <label className="soundboard-volume">
        <span>Volumen</span>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={volume}
          aria-label="Volumen de los sonidos"
          aria-valuetext={`${volume} %`}
          onChange={(e) => soundboardSettings.setVolume(Number(e.target.value))}
        />
        <span className="soundboard-value" aria-hidden="true">{volume} %</span>
      </label>
      {session.e2ee && <p className="soundboard-note">{E2EE_SOUNDS_TEXT}</p>}
      {/* La región existe siempre para que se anuncie cuando aparece el motivo. */}
      <p className="soundboard-note" role="status">{blocked}</p>
      <Alert message={error} />
      <Alert message={roleLost ? ROLE_LOST_TEXT : null} />
      <Alert message={uploads.failure} />
      {list.loading ? (
        <p className="soundboard-note" role="status">Cargando sonidos…</p>
      ) : list.error ? (
        <>
          <Alert message={list.error.message} />
          <button type="button" className="dock-solid ghost" onClick={list.reload}>Reintentar</button>
        </>
      ) : !sounds?.length ? (
        <p className="soundboard-note">
          {canManage
            ? "Este servidor todavía no tiene sonidos. Como administrador, puedes añadir el primero."
            : "Este servidor todavía no tiene sonidos. Los añaden sus administradores."}
        </p>
      ) : (
        <ul className="soundboard-grid">
          {sounds.map((sound) => {
            const label = removing ? `Quitar «${sound.name}»` : `Reproducir «${sound.name}»`;
            // Si suena varias veces, el borde sigue a la última.
            const playback = playing.findLast((p) => p.soundId === sound.id);
            return (
              <li key={sound.id}>
                <button
                  type="button"
                  className={removing ? "ghost soundboard-remove" : "ghost"}
                  data-focus={`sound-${sound.id}`}
                  aria-label={label}
                  title={removing ? label : sound.name}
                  // Quitar no depende de poder oír ni pulsar.
                  disabled={!removing && blocked !== null}
                  onClick={() => (removing ? onRemove(sound) : void play(sound))}
                >
                  <span className="soundboard-emoji" aria-hidden="true">{sound.emoji ?? <SpeakerIcon />}</span>
                  <span className="soundboard-name">{sound.name}</span>
                  {removing && <TrashIcon size={14} className="soundboard-trash" />}
                  {playback && <PlaybackBorder key={playback.id} playback={playback} />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {canManage && sounds && (
        <>
          <div className="soundboard-manage">
            {/* `aria-disabled` y no `disabled`: sigue en el recorrido del teclado y explica por qué no se puede. */}
            <button
              type="button"
              className="dock-solid ghost"
              data-focus="add"
              aria-disabled={addBlocked !== null || undefined}
              aria-describedby={addBlocked ? fullId : undefined}
              onClick={() => !addBlocked && onAdd()}
            >
              Añadir
            </button>
            {sounds.length > 0 && (
              <button type="button" className="dock-solid ghost" data-focus="remove-toggle" aria-pressed={removing} onClick={onToggleRemoving}>
                Quitar
              </button>
            )}
          </div>
          {addBlocked && <p className="soundboard-note" id={fullId}>{addBlocked}</p>}
        </>
      )}
    </div>
  );
}

/**
 * Borde que se rellena mientras suena. Lo transcurrido se fija al montarlo (retraso negativo): recalcularlo en cada pintado
 * haría saltar el relleno. Lo quita el reproductor, no el final de la animación. Los estilos van por CSSOM, que la CSP admite.
 */
function PlaybackBorder({ playback }: { playback: Playback }) {
  const [style] = useState(() => ({
    animationDuration: `${playback.durationMs}ms`,
    animationDelay: `${Math.min(0, playback.startedAt - performance.now())}ms`,
  }));
  return <span className="soundboard-progress" aria-hidden="true" style={style} />;
}
