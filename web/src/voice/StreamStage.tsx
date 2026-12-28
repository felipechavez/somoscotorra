import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EyeIcon, EyeOffIcon, FullscreenExitIcon, FullscreenIcon, ScreenIcon, SpeakerIcon, SpeakerOffIcon } from "../components/icons";
import { supportsFullscreen, type ScreenStream } from "./screen";
import { useVoice } from "./VoiceContext";

/** Vista de transmisiones de la sala: un visor por cada transmisión que se mira (al abrirla, todas) y la lista de todas. El vídeo solo se pide mientras se mira. */
export function StreamStage() {
  const { session, watch, unwatch, watchAll, unwatchAll, attachStage } = useVoice();
  useEffect(() => attachStage(), [attachStage]);

  if (!session) return null;
  const streams = session.streams;
  const watched = session.watching.flatMap((id) => streams.filter((s) => s.userId === id));

  return (
    <section className="stage" aria-label="Transmisiones de la sala">
      {watched.length > 0 ? (
        <div className={watched.length > 1 ? "stage-grid multiple" : "stage-grid"}>
          {watched.map((s) => <StreamViewer key={s.userId} stream={s} listening={session.listening === s.userId} deafened={session.deafened} />)}
        </div>
      ) : (
        <div className="channel-empty stage-empty">
          <span className="channel-empty-mark" aria-hidden="true"><ScreenIcon size={30} /></span>
          <h3 className="channel-empty-title">
            {streams.length === 0 ? "Nadie está compartiendo pantalla ahora mismo." : "Elige una transmisión para verla."}
          </h3>
          {streams.length === 0 && <p className="channel-empty-text">Cuando alguien comparta pantalla en una sala de voz, aparecerá aquí.</p>}
        </div>
      )}

      {streams.length > 1 && (
        <div className="stage-actions">
          <button type="button" className="secondary" disabled={watched.length === streams.length} onClick={watchAll}>Ver todas</button>
          {watched.length > 1 && <button type="button" className="secondary" onClick={unwatchAll}>Dejar de ver todas</button>}
        </div>
      )}

      {streams.length > 0 && (
        <ul className="stream-list" aria-label="Transmisiones activas">
          {streams.map((s) => {
            const isWatched = session.watching.includes(s.userId);
            const action = `${isWatched ? "Dejar de ver" : s.local ? "Ver vista previa de" : "Ver"} ${streamLabel(s)}`;
            return (
              <li key={s.userId} data-testid="stream-item">
                <span className="member-name">{s.local ? "Tu pantalla" : s.name}</span>
                <span className="live-badge">En vivo</span>
                {s.audio && <span className="hint">con audio</span>}
                <button type="button" className="secondary" aria-label={action} title={action} onClick={() => (isWatched ? unwatch(s.userId) : watch(s.userId))}>
                  {isWatched ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const streamLabel = (s: ScreenStream) => (s.local ? "tu pantalla" : `la transmisión de ${s.name}`);

function StreamViewer({ stream, listening, deafened }: { stream: ScreenStream; listening: boolean; deafened: boolean }) {
  const { unwatch, listen, attachVideo } = useVoice();
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const { userId } = stream;

  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    return attachVideo(userId, element);
  }, [userId, attachVideo]);

  // Efecto de maquetación: su limpieza corre con el visor todavía en el documento.
  useLayoutEffect(() => {
    const box = boxRef.current;
    const update = () => setFullscreen(document.fullscreenElement !== null && document.fullscreenElement === box);
    document.addEventListener("fullscreenchange", update);
    return () => {
      document.removeEventListener("fullscreenchange", update);
      // Al quitar este visor no puede quedar su pantalla completa huérfana; la de otro visor no se toca.
      if (box && document.fullscreenElement === box) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  const title = stream.local ? "Vista previa de tu pantalla" : `Pantalla de ${stream.name}`;
  const hasAudio = stream.audio && !stream.local;
  // Ensordecido no suena nada: la elección se conserva, pero sin marca.
  const sounding = hasAudio && listening && !deafened;
  const listenLabel = `${listening ? "Silenciar" : "Escuchar"} ${streamLabel(stream)}`;
  const fullscreenLabel = `Pantalla completa de ${streamLabel(stream)}`;
  const unwatchLabel = `Dejar de ver ${streamLabel(stream)}`;
  const toggleFullscreen = () => {
    const box = boxRef.current;
    if (!box) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void box.requestFullscreen().catch(() => undefined);
  };

  return (
    <div className={sounding ? "stage-viewer sounding" : "stage-viewer"} ref={boxRef} role="group" aria-label={title} data-fullscreen={fullscreen ? "true" : "false"}>
      <video ref={videoRef} className="stage-video" data-testid="stream-video" aria-label={title} autoPlay playsInline muted />
      {!stream.live && <p className="stage-loading" role="status">Cargando la transmisión…</p>}
      <div className="stage-toolbar">
        <span className="stage-title">{title}</span>
        {sounding && <span className="stage-sounding">Con sonido</span>}
        {hasAudio && (
          <button type="button" className="secondary" aria-label={listenLabel} title={listenLabel} onClick={() => listen(listening ? null : userId)}>
            {listening ? <SpeakerOffIcon /> : <SpeakerIcon />}
          </button>
        )}
        {supportsFullscreen() && (
          <button type="button" className="secondary" aria-label={fullscreenLabel} title={fullscreen ? "Salir de pantalla completa" : fullscreenLabel} aria-pressed={fullscreen} onClick={toggleFullscreen}>
            {fullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
          </button>
        )}
        <button type="button" className="secondary" aria-label={unwatchLabel} title={unwatchLabel} onClick={() => unwatch(userId)}><EyeOffIcon /></button>
      </div>
    </div>
  );
}
