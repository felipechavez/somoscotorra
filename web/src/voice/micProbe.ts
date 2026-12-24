/** Captura de micrófono que solo sirve para tener el permiso concedido; hay que detenerla. */
export interface MicProbe {
  stop: () => void;
}

/** Errores que significan «no hay permiso o micrófono»: repetir la petición no serviría y volvería a preguntar. */
const UNAVAILABLE = new Set(["NotAllowedError", "SecurityError", "NotFoundError"]);

/**
 * Pide el micrófono (el guardado, como preferencia). `unavailable` es el error cuando no hay permiso o micrófono; cualquier
 * otro fallo, o un navegador sin `getUserMedia`, se ignora y la entrada sigue como si no se hubiera pedido.
 */
export async function openMicProbe(deviceId: string | null): Promise<{ probe: MicProbe | null; unavailable: unknown }> {
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  if (!media?.getUserMedia) return { probe: null, unavailable: null };
  try {
    const stream = await media.getUserMedia({ audio: deviceId ? { deviceId: { ideal: deviceId } } : true });
    return { probe: { stop: () => stream.getTracks().forEach((track) => track.stop()) }, unavailable: null };
  } catch (error) {
    return { probe: null, unavailable: UNAVAILABLE.has((error as { name?: string }).name ?? "") ? error : null };
  }
}
