import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { Alert } from "../components/Alert";
import { ChevronDownIcon, HangUpIcon, HeadphonesIcon, MicIcon, ScreenIcon } from "../components/icons";
import type { VoiceStatus } from "./controller";
import { AudioSettings } from "./AudioSettings";
import { SCREEN_UNSUPPORTED_TEXT, supportsScreenShare } from "./screen";
import { useAuth } from "../auth/AuthContext";
import { useDesktopSettings } from "../desktop/settingsStore";
import { shortcutLabel } from "../desktop/shortcut";
import { SERVER_MUTED_TEXT } from "./messages";
import { decryptFailureText } from "./e2ee";
import { LockIcon } from "./icons";
import { participantsOf } from "./state";
import { useVoice } from "./VoiceContext";
import { useVoiceDockTarget } from "./VoiceDock";
import { Soundboard } from "./soundboard/Soundboard";
import { useSoundPlayback } from "./soundboard/useSoundPlayback";
import { useUploads } from "./soundboard/useUploads";
import { NoiseFallbackNotice } from "./noise/NoiseControls";

const STATUS_TEXT: Record<VoiceStatus, string> = {
  connecting: "Conectando…",
  connected: "Conectado",
  reconnecting: "Reconectando…",
  disconnected: "Desconectado",
};

/**
 * Barra de la llamada: punto con pulso con el estado de la conexión (canal y servidor en su tooltip), silencio, ensordecido, pantalla,
 * sonidos, expandir y salida, y debajo solo los avisos que apliquen. Expandida, encima de la fila muestra el estado en texto, el canal,
 * el servidor y los ajustes de audio. La elección dura lo que la sesión de voz.
 * Con una ranura de barra lateral registrada (ver VoiceDock) se pinta ahí mediante un portal; si no, en `.app-main`.
 */
export function VoicePanel() {
  const { session, states, leave, retry, changePassword, toggleMute, toggleDeafen, toggleScreenShare, openStage, startAudio, setDevice } = useVoice();
  const { user } = useAuth();
  const desktop = useDesktopSettings();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const dock = useVoiceDockTarget();
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  // Antes del `return`: oye los sonidos del panel mientras dure la llamada, con el panel abierto o cerrado.
  const sounds = useSoundPlayback();
  // Aquí y no en el botón: el portal de abajo lo vuelve a montar al entrar o salir de la barra lateral.
  const uploads = useUploads(session);
  if (!session) {
    if (expanded) setExpanded(false);
    return null;
  }

  const active = session.status !== "disconnected";
  // El aviso de LiveKit manda; el estado de voz del servidor lo confirma para quien aún no lo ha recibido.
  const serverMuted = participantsOf(states, session.channelId).some((p) => p.userId === user?.id && p.serverMuted);
  const micBlocked = session.micBlocked || serverMuted;
  const canShare = supportsScreenShare();
  const streamCount = session.streams.length;
  const muteLabel = session.listenOnly ? "Activar micrófono" : "Silenciar";
  const shareLabel = session.screenSharing ? "Dejar de compartir" : "Compartir pantalla";
  const nameOf = (userId: string) => participantsOf(states, session.channelId).find((p) => p.userId === userId)?.displayName ?? "otro participante";
  const namesWith = (status: string, others = false) =>
    Object.entries(session.encryption).filter(([id, st]) => st === status && (!others || id !== user?.id)).map(([id]) => nameOf(id));
  const undecryptable = active ? namesWith("failed") : [];
  // La propia conexión nunca queda en «plain» (no se publica sin cifrar), pero se excluye por si acaso.
  const unencrypted = active ? namesWith("plain", true) : [];
  const where = `${session.channelName} · ${session.serverName}`;
  const e2eeText = active ? "Cifrado de extremo a extremo con la contraseña del canal." : "Cifrado de extremo a extremo";

  const expandButton = (
    <button
      type="button"
      className="dock-btn dock-expand ghost"
      aria-label="Detalles y ajustes de voz"
      title={expanded ? "Contraer" : "Expandir"}
      aria-expanded={expanded}
      aria-controls={detailsId}
      onClick={() => setExpanded(!expanded)}
    >
      <ChevronDownIcon />
    </button>
  );

  const panel = (
    <section className="voice-panel" aria-label="Conexión de voz">
      {/* Contraído solo queda, oculto a la vista, el canal y el servidor para los lectores de pantalla. */}
      <div id={detailsId} className={expanded ? "voice-details" : "visually-hidden"}>
        {/* El estado ya lo anuncia la región viva del icono: aquí es solo visual. */}
        {expanded && <p className="voice-title" aria-hidden="true" data-status={session.status}>{STATUS_TEXT[session.status]}</p>}
        <p className="voice-where">
          <span className="visually-hidden">Canal de voz </span>
          {where}
        </p>
        {expanded && active && session.status !== "connecting" && <AudioSettings session={session} setDevice={setDevice} />}
      </div>
      <div className="voice-controls">
        <span className="voice-state-icon" data-status={session.status} title={`${STATUS_TEXT[session.status]} · ${where}`}>
          <span className="voice-pulse" aria-hidden="true" />
          <span className="voice-status visually-hidden" role="status" data-status={session.status}>{STATUS_TEXT[session.status]}</span>
        </span>
        {session.e2ee && (
          <span className="voice-e2ee" title={e2eeText} data-testid={active ? "e2ee-status" : undefined}>
            <LockIcon label={e2eeText} />
          </span>
        )}
        {!active && expandButton}
        {active ? (
          <>
            <button
              type="button"
              className="dock-btn ghost"
              aria-label={muteLabel}
              aria-pressed={session.listenOnly ? undefined : session.muted || session.deafened}
              disabled={session.status === "connecting" || micBlocked}
              title={micBlocked ? SERVER_MUTED_TEXT : muteLabel}
              onClick={toggleMute}
            >
              <MicIcon />
              <span className="visually-hidden">{muteLabel}</span>
            </button>
            <button type="button" className="dock-btn ghost" aria-label="Ensordecer" title="Ensordecer" aria-pressed={session.deafened} disabled={session.status === "connecting"} onClick={toggleDeafen}>
              <HeadphonesIcon />
              <span className="visually-hidden">Ensordecer</span>
            </button>
            {canShare && (
              <button
                type="button"
                className="dock-btn dock-share ghost"
                aria-label={shareLabel}
                aria-pressed={session.screenSharing}
                disabled={session.status !== "connected" || session.screenPending || (!session.screenAllowed && !session.screenSharing)}
                title={!session.screenAllowed ? "Un moderador ha detenido tu pantalla: podrás volver a compartir al entrar de nuevo a la sala." : shareLabel}
                onClick={toggleScreenShare}
              >
                <ScreenIcon />
                <span className="visually-hidden">{shareLabel}</span>
              </button>
            )}
            <Soundboard
              key={session.channelId}
              session={session}
              serverMuted={micBlocked}
              onPress={sounds.resume}
              onPreview={sounds.preview}
              onStopPreview={sounds.stopPreview}
              playing={sounds.playing}
              uploads={uploads}
            />
            {expandButton}
            <button type="button" className="dock-btn dock-leave ghost" aria-label="Desconectar" title="Desconectar" onClick={leave}>
              <HangUpIcon />
              <span className="visually-hidden">Desconectar</span>
            </button>
          </>
        ) : (
          <div className="voice-actions">
            {session.canRetry && <button type="button" className="dock-solid ghost" onClick={retry}>Volver a entrar</button>}
            <button type="button" className="dock-solid ghost" onClick={leave}>Cerrar</button>
          </div>
        )}
      </div>

      {undecryptable.map((name) => (
        <p key={name} className="voice-notice" role="alert" data-testid="decrypt-warning">{decryptFailureText(name)}</p>
      ))}
      {undecryptable.length > 0 && (
        <p className="voice-notice">
          <button type="button" className="dock-solid ghost" onClick={changePassword}>Reintroducir contraseña</button>
        </p>
      )}
      {unencrypted.map((name) => (
        <p key={name} className="voice-notice" role="status" data-testid="plain-warning">{name} emite sin cifrar: se ignora.</p>
      ))}
      <Alert message={session.error} />
      {micBlocked && active && <p className="voice-notice" role="status" data-testid="server-muted-notice">{SERVER_MUTED_TEXT}</p>}
      {session.notice && session.notice !== SERVER_MUTED_TEXT && <p className="voice-notice" role="status">{session.notice}</p>}
      {session.screenNotice && <p className="voice-notice" role="status" data-testid="screen-notice">{session.screenNotice}</p>}
      {active && <NoiseFallbackNotice noiseFilter={session.noiseFilter} status={session.status} />}
      {active && session.pushToTalk && !micBlocked && (
        <p className="voice-ptt" role="status" data-testid="ptt-indicator" data-transmitting={session.transmitting}>
          {session.transmitting
            ? "Transmitiendo"
            : `Push-to-talk: mantén ${desktop ? shortcutLabel(desktop.pttShortcut) : "el atajo"} para hablar`}
        </p>
      )}
      {active && !canShare && <p className="voice-notice">{SCREEN_UNSUPPORTED_TEXT}</p>}
      {session.audioBlocked && active && (
        <p className="voice-notice">
          El navegador ha bloqueado el audio hasta que interactúes con la página.{" "}
          <button
            type="button"
            className="dock-solid ghost"
            onClick={() => {
              sounds.resume();
              startAudio();
            }}
          >
            Activar audio
          </button>
        </p>
      )}

      {active && streamCount > 0 && (
        <button
          type="button"
          className="dock-text ghost"
          onClick={() => {
            openStage();
            // Si ya estás en ese servidor, la vista se abre donde estás; si no, se va a él.
            const base = `/servers/${session.serverId}`;
            if (pathname !== base && !pathname.startsWith(`${base}/channels/`)) void navigate(base);
          }}
        >
          Ver transmisiones ({streamCount})
        </button>
      )}
    </section>
  );
  return dock ? createPortal(panel, dock) : panel;
}
