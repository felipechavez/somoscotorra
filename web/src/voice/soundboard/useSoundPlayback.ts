import { useCallback, useLayoutEffect, useRef } from "react";
import { useRealtimeEvent } from "../../realtime/RealtimeContext";
import { useVoice } from "../VoiceContext";
import { soundPlayback, type PlaybackSource } from "./playback";
import { SoundPlayer } from "./player";
import { soundboardSettings } from "./settings";

/**
 * Une la llamada y el evento `SoundPlayed` con el reproductor. Hay un reproductor por canal mientras la llamada está viva:
 * al salir o cambiar de canal se cierra y libera todo; ensordecerse o apagar los sonidos corta lo que suena y lo que se
 * está descargando. `playing` dice qué suena y es la misma fuente aunque cambie el reproductor. `resume` y `preview` (la
 * escucha local del alta) son para llamarlos dentro de un gesto del usuario.
 */
export function useSoundPlayback(): {
  resume: () => void;
  preview: (samples: Float32Array<ArrayBuffer>) => Promise<boolean>;
  stopPreview: () => void;
  playing: PlaybackSource;
} {
  const { session } = useVoice();
  const channelId = session && session.status !== "disconnected" ? session.channelId : null;
  const deafened = session?.deafened ?? false;
  const outputId = session?.outputId ?? "";
  const sessionRef = useRef(session);
  const playerRef = useRef<SoundPlayer | null>(null);

  // Efectos de maquetación: se aplican en cuanto se pinta el cambio, antes de que pueda arrancar una descarga pendiente.
  useLayoutEffect(() => {
    sessionRef.current = session;
  });
  useLayoutEffect(() => {
    if (!channelId) return;
    const player = new SoundPlayer();
    player.setVolume(soundboardSettings.getSnapshot().volume);
    playerRef.current = player;
    const unfollow = player.playback.subscribe(() => soundPlayback.set(player.playback.getSnapshot()));
    const unsubscribe = soundboardSettings.subscribe(() => {
      const { enabled, volume } = soundboardSettings.getSnapshot();
      player.setVolume(volume);
      if (!enabled) player.stop();
    });
    return () => {
      unsubscribe();
      // Antes de dejar de seguirlo: al cerrar avisa de que ya no suena nada.
      player.close();
      unfollow();
      playerRef.current = null;
    };
  }, [channelId]);
  useLayoutEffect(() => {
    if (deafened) playerRef.current?.stop();
  }, [deafened, channelId]);
  useLayoutEffect(() => {
    playerRef.current?.setOutput(outputId);
  }, [outputId, channelId]);

  useRealtimeEvent("SoundPlayed", ({ serverId, channelId: target, soundId, userId }) => {
    // Se comprueba al llegar el evento y otra vez cuando el audio está listo.
    const allowed = () => {
      const current = sessionRef.current;
      return !!current && current.status === "connected" && current.channelId === target && !current.deafened && soundboardSettings.getSnapshot().enabled;
    };
    if (allowed()) void playerRef.current?.play(serverId, soundId, allowed, userId);
  });

  const resume = useCallback(() => playerRef.current?.resume(), []);
  // Ensordecido no suena nada; con los sonidos apagados sí: la escucha la pide uno mismo.
  const preview = useCallback(
    (samples: Float32Array<ArrayBuffer>) =>
      (!sessionRef.current?.deafened && playerRef.current?.preview(samples)) || Promise.resolve(false),
    [],
  );
  const stopPreview = useCallback(() => playerRef.current?.stopPreview(), []);
  return { resume, preview, stopPreview, playing: soundPlayback };
}
