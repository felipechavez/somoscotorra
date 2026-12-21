import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api/errors";
import { getAccessToken, REAUTH_WINDOW_MS, tokenReauthenticatedAt } from "../api/session";

/** Margen para que la interfaz no ofrezca una operación que la API ya rechazaría por unos segundos. */
const SAFETY_MS = 10_000;

/** ¿La API pidió reautenticar? Es un 403 con `reauth: true`, nunca un 401: no cierra la sesión. */
export function isReauthRequired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.extensions.reauth === true;
}

export interface RecentAuth {
  /** El access token lleva un `rat` vigente (contraseña y segundo factor recientes). */
  recent: boolean;
  /** La API respondió que hace falta reautenticar: se pasa a «no reciente» aunque el reloj local dijera lo contrario. */
  expire: () => void;
}

function remainingMs(): number {
  const token = getAccessToken();
  const at = token ? tokenReauthenticatedAt(token) : null;
  return at === null ? 0 : at + REAUTH_WINDOW_MS - SAFETY_MS - Date.now();
}

/** Estado de la reautenticación reciente según el `rat` del access token, que caduca solo a los 5 minutos. */
export function useRecentAuth(): RecentAuth {
  const [remaining, setRemaining] = useState(remainingMs);
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = setTimeout(() => setRemaining(0), remaining);
    return () => clearTimeout(timer);
  }, [remaining]);
  const expire = useCallback(() => setRemaining(0), []);
  return { recent: remaining > 0, expire };
}
