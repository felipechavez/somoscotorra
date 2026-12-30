import { useContext, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { soundsApi } from "../../api/client";
import { ApiError } from "../../api/errors";
import { hasRole, type Sound } from "../../api/types";
import { Alert } from "../../components/Alert";
import { SoundboardIcon, SpeakerIcon } from "../../components/icons";
import { useAnchoredPosition } from "../../components/useAnchoredPosition";
import { useLoad } from "../../hooks";
import { ServersContext } from "../../pages/ServersContext";
import { useRealtimeEvent } from "../../realtime/RealtimeContext";
import type { VoiceSession } from "../controller";
import { soundboardSettings, useSoundboardSettings } from "./settings";

export const E2EE_SOUNDS_TEXT = "Los sonidos no van cifrados: el servidor sabe cuál se pulsa y cuándo.";
export const DEAFENED_TEXT = "Estás ensordecido: no oyes los sonidos ni puedes reproducirlos.";
export const MUTED_BY_MOD_TEXT = "Un moderador te ha silenciado: oyes los sonidos, pero no puedes reproducirlos.";
export const DISABLED_TEXT = "Has apagado los sonidos: no los oyes ni puedes reproducirlos.";
export const NOT_CONNECTED_TEXT = "Los sonidos estarán disponibles al recuperar la conexión.";

interface Props {
  session: VoiceSession;
  /** Silencio de moderador: se oye, pero no se puede pulsar. */
  serverMuted: boolean;
  /** Dentro del gesto de pulsar: deja sonar el audio si el navegador lo tenía suspendido. */
  onPress: () => void;
}

/** Botón «Sonidos» de la barra de la llamada y su panel flotante. */
export function Soundboard({ session, serverMuted, onPress }: Props) {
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
        onClick={() => setOpen(!open)}
      >
        <SoundboardIcon />
        <span className="visually-hidden">Sonidos</span>
      </button>
      {open &&
        createPortal(
          <SoundboardPanel session={session} serverMuted={serverMuted} onPress={onPress} anchorRef={buttonRef} onClose={() => setOpen(false)} />,
          document.body,
        )}
    </>
  );
}

function SoundboardPanel({ session, serverMuted, onPress, anchorRef, onClose }: Props & { anchorRef: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const { serverId } = session;
  const panelRef = useRef<HTMLDivElement>(null);
  const switchRef = useRef<HTMLInputElement>(null);
  const { enabled, volume } = useSoundboardSettings();
  // El servidor de la llamada, que puede no ser el que se está viendo.
  const role = useContext(ServersContext)?.servers.find((s) => s.id === serverId)?.role;
  const list = useLoad(() => soundsApi.list(serverId), serverId);
  const [error, setError] = useState<string | null>(null);

  useAnchoredPosition(true, anchorRef, panelRef, { minWidth: 288, maxHeight: 420 });
  useRealtimeEvent("SoundsChanged", (event) => {
    if (event.serverId === serverId) list.reload();
  });
  // Tras una reconexión pudieron perderse cambios.
  useRealtimeEvent("Ready", () => list.reload());

  useEffect(() => {
    switchRef.current?.focus();
  }, []);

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
  return (
    <div ref={panelRef} className="soundboard" role="dialog" aria-label="Sonidos" tabIndex={-1} onKeyDown={onTab}>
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
      {list.loading ? (
        <p className="soundboard-note" role="status">Cargando sonidos…</p>
      ) : list.error ? (
        <>
          <Alert message={list.error.message} />
          <button type="button" className="dock-solid ghost" onClick={list.reload}>Reintentar</button>
        </>
      ) : !sounds?.length ? (
        <p className="soundboard-note">
          {role && hasRole(role, "Admin")
            ? "Este servidor todavía no tiene sonidos. Como administrador, puedes añadir el primero."
            : "Este servidor todavía no tiene sonidos. Los añaden sus administradores."}
        </p>
      ) : (
        <ul className="soundboard-grid">
          {sounds.map((sound) => (
            <li key={sound.id}>
              <button type="button" className="ghost" aria-label={`Reproducir «${sound.name}»`} title={sound.name} disabled={blocked !== null} onClick={() => void play(sound)}>
                <span className="soundboard-emoji" aria-hidden="true">{sound.emoji ?? <SpeakerIcon />}</span>
                <span className="soundboard-name">{sound.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
