import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * Resultado con el que Keycloak devuelve al usuario (`?password=` o `?mfa=`). Se guarda al llegar y el parámetro se
 * quita de la URL: recargar la página no repite el aviso ni lo deja en el historial.
 */
export function useReturnedResult<T>(name: string, parse: (code: string | null) => T | null): T | null {
  const [params, setParams] = useSearchParams();
  const [result] = useState(() => parse(params.get(name)));
  useEffect(() => {
    if (!params.has(name)) return;
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete(name);
      return next;
    }, { replace: true });
  }, [params, setParams, name]);
  return result;
}
