import { useState } from "react";
import { soundsApi } from "../../api/client";
import type { VoiceSession } from "../controller";
import { uploadFailureText, type UploadSound } from "./upload";

export interface Uploads {
  pending: boolean;
  /** Motivo por el que no se guardó (o no se sabe) lo enviado con un diálogo que ya se había cerrado. */
  failure: string | null;
  /** Cambia cuando una subida termina, bien o mal: hay que volver a pedir la lista. */
  settled: number;
  start: UploadSound;
  forget: () => void;
}

const idle = (channelId: string | null) => ({ channelId, pending: false, failure: null as string | null, settled: 0 });

/**
 * La subida de sonidos de la llamada. Vive en `VoicePanel`, por encima de su portal: la barra (y con ella el botón, el panel
 * y el diálogo) se vuelve a montar al pasar de la barra lateral a Inicio o Ajustes. Se reinicia al cambiar de canal o salir:
 * entonces la petición termina sola y nada reacciona a ella.
 */
export function useUploads(session: VoiceSession | null): Uploads {
  const channelId = session && session.status !== "disconnected" ? session.channelId : null;
  const serverId = session?.serverId ?? "";
  const [state, setState] = useState(() => idle(channelId));
  if (state.channelId !== channelId) setState(idle(channelId));

  return {
    pending: state.pending,
    failure: state.failure,
    settled: state.settled,
    forget: () => setState((current) => ({ ...current, failure: null })),
    start: async (sound, watched) => {
      // Cada reinicio deja un objeto nuevo sin esta marca: volver al mismo canal no recupera lo que quedó pendiente.
      const upload = Symbol();
      let failure: string | null = null;
      setState((current) => ({ ...current, pending: true, failure: null, upload }));
      try {
        await soundsApi.create(serverId, sound);
      } catch (error) {
        if (!watched()) failure = uploadFailureText(sound.name, error);
        throw error;
      } finally {
        setState((current) =>
          "upload" in current && current.upload === upload
            ? { ...current, pending: false, failure, settled: current.settled + 1 }
            : current,
        );
      }
    },
  };
}
