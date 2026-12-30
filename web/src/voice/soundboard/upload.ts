import { ApiError } from "../../api/errors";

export const UNKNOWN_RESULT_TEXT =
  "No se pudo confirmar si el sonido se ha guardado. Antes de repetirlo, comprueba en el panel que no esté ya.";

export const UPLOADING_TEXT = "Subiendo… Puedes cerrar: la subida sigue.";

export type NewSound = { name: string; emoji: string | null; audio: string };
/** Envía el sonido. `watched` dice si el diálogo sigue abierto para enseñar él el rechazo. */
export type UploadSound = (sound: NewSound, watched: () => boolean) => Promise<void>;

/** Sin respuesta (status 0), la API puede haberlo guardado. */
export const unknownResult = (error: unknown) => error instanceof ApiError && error.status === 0;

/** Lo que se cuenta en el panel cuando el diálogo ya no está para enseñarlo junto a sus campos. */
export function uploadFailureText(name: string, error: unknown): string {
  if (unknownResult(error)) return `«${name}»: ${UNKNOWN_RESULT_TEXT}`;
  const fields = error instanceof ApiError ? Object.values(error.fieldErrors).flat().join(" ") : "";
  return `No se ha añadido «${name}»: ${fields || (error instanceof Error ? error.message : "no se pudo añadir el sonido.")}`;
}
