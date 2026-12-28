import type { VoiceParticipant } from "../api/types";
import type { VoiceStatus } from "./controller";

export type VoiceSound = "join" | "leave" | "mute" | "unmute" | "deafen" | "undeafen";

// Ojo con los nombres: `mute.mp3` y `unmute.mp3` son de ensordecer y volver a oír, no de los sonidos `mute` y `unmute`.
const SOURCES: Record<VoiceSound, string> = {
  join: "/sounds/entrada.wav", leave: "/sounds/salida.wav", mute: "/sounds/sonido-off.mp3", unmute: "/sounds/sonido-on.mp3",
  deafen: "/sounds/mute.mp3", undeafen: "/sounds/unmute.mp3",
};
// Los de silencio y ensordecer están grabados mucho más bajo que los de entrada y salida.
const VOLUMES: Record<VoiceSound, number> = { join: 0.5, leave: 0.5, mute: 1, unmute: 1, deafen: 1, undeafen: 1 };

/** Último sonido de silenciarse, volver a hablar, ensordecerse o volver a oír: el siguiente lo corta. */
let lastMuteAudio: HTMLAudioElement | null = null;

/**
 * Reproduce un sonido de la llamada por el altavoz elegido en el panel de voz (`outputId`; vacío o `default` = el del
 * sistema). Los de silencio y ensordecer se cortan entre sí. Nunca lanza: un autoplay bloqueado, un fallo de `setSinkId` o de audio
 * se ignoran.
 */
export function playVoiceSound(sound: VoiceSound, outputId?: string): void {
  try {
    const audio = new Audio(SOURCES[sound]);
    audio.volume = VOLUMES[sound];
    const toggle = sound === "mute" || sound === "unmute" || sound === "deafen" || sound === "undeafen";
    if (toggle) {
      lastMuteAudio?.pause();
      lastMuteAudio = audio;
    }
    const start = () => {
      // Cortado mientras esperaba a `setSinkId`: ya no debe arrancar.
      if (toggle && lastMuteAudio !== audio) return;
      void audio.play().catch(() => undefined);
    };
    const sink = (audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId;
    if (outputId && outputId !== "default" && typeof sink === "function") {
      sink.call(audio, outputId).then(start, start);
    } else start();
  } catch {
    // Sin soporte de audio: la llamada no depende de estos sonidos.
  }
}

/** Sonidos que corresponden a pasar de una lista de participantes a otra, sin contar al usuario propio. */
export function diffParticipants(
  previous: readonly Pick<VoiceParticipant, "userId">[],
  next: readonly Pick<VoiceParticipant, "userId">[],
  selfId: string | undefined,
): VoiceSound[] {
  const before = new Set(previous.map((p) => p.userId));
  const after = new Set(next.map((p) => p.userId));
  const sounds: VoiceSound[] = [];
  if ([...after].some((id) => id !== selfId && !before.has(id))) sounds.push("join");
  if ([...before].some((id) => id !== selfId && !after.has(id))) sounds.push("leave");
  return sounds;
}

export interface SoundSession {
  channelId: string;
  status: VoiceStatus;
}

/**
 * Decide qué sonidos tocan según evolucionan la sesión propia y los participantes de su canal.
 * - Propio: entrada al pasar a `connected` en un canal; salida al dejar de estar conectado o cambiar de canal.
 * - Con `silenced` (ensordecido) no suena nada, pero la referencia se mantiene al día.
 * - Si la lista del canal aún no se ha cargado (`participants` null) no hay referencia: la primera lista que llegue
 *   la fija sin sonar (evita un `join` espurio por un snapshot tardío).
 * - Ajenos: solo por diferencias entre listas mientras se está `connected`. El estado inicial al conectar y los
 *   cambios durante la conexión solo actualizan la referencia, sin sonar. En una reconexión propia se conserva la
 *   referencia y, al volver, suena solo la diferencia neta.
 */
export function createVoiceSoundTracker(play: (sound: VoiceSound) => void) {
  let channelId: string | null = null; // canal en el que se estaba conectado
  let baseline: readonly Pick<VoiceParticipant, "userId">[] | null = null;

  return function update(
    session: SoundSession | null,
    participants: readonly Pick<VoiceParticipant, "userId">[] | null,
    selfId: string | undefined,
    silenced = false,
  ): void {
    const emit = (sound: VoiceSound) => {
      if (!silenced) play(sound);
    };
    const connectedId = session && session.status === "connected" ? session.channelId : null;
    if (channelId !== null && connectedId === null && session?.status === "reconnecting" && session.channelId === channelId) {
      return; // reconexión propia: ni salida ni sonidos; al volver se compara con la lista previa
    }
    if (channelId !== null && connectedId !== channelId) emit("leave");
    if (connectedId !== null && connectedId !== channelId) emit("join");
    else if (connectedId !== null && baseline && participants) diffParticipants(baseline, participants, selfId).forEach(emit);
    channelId = connectedId;
    baseline = participants;
  };
}
