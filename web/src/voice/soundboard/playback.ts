/** Una reproducción en curso en este equipo. */
export interface Playback {
  /** Distinto en cada arranque: repetir un sonido es otra reproducción. */
  id: number;
  soundId: string;
  /** Quién lo pulsó, si el evento lo dice. */
  userId?: string;
  /** `performance.now()` del arranque. */
  startedAt: number;
  /** La del audio decodificado, no la que dice la lista. */
  durationMs: number;
}

export interface PlaybackSource {
  subscribe: (listener: () => void) => () => void;
  /** Las reproducciones en curso, por orden de arranque. Solo cambia al empezar, terminar o cortarse una. */
  getSnapshot: () => readonly Playback[];
}

const SILENCE: readonly Playback[] = [];

/** Guarda qué suena y avisa. Un fallo de quien escucha no llega a quien publica ni deja sin aviso a los demás. */
export class PlaybackStore implements PlaybackSource {
  private snapshot = SILENCE;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly getSnapshot = () => this.snapshot;

  set(playing: readonly Playback[]): void {
    if (!playing.length && !this.snapshot.length) return;
    this.snapshot = playing.length ? playing : SILENCE;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // El audio y los demás avisos siguen.
      }
    }
  }
}

/** Lo que suena en este equipo: lo llena `useSoundPlayback` y lo leen el panel y la lista de la sala. */
export const soundPlayback = new PlaybackStore();
