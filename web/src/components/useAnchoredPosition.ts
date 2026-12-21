import { useLayoutEffect, type RefObject } from "react";

/** Separación con el ancla y margen mínimo con el borde de la ventana, en píxeles. */
const GAP = 4;
const EDGE = 8;

/**
 * Coloca un elemento flotante (`position: fixed`, así no lo recortan los contenedores con `overflow`) junto a su ancla:
 * debajo, o encima si abajo no cabe y arriba hay más sitio; nunca fuera de la ventana. Se recalcula al desplazar o
 * redimensionar. Se aplica directamente al estilo del elemento para no provocar otro render.
 */
export function useAnchoredPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  floatingRef: RefObject<HTMLElement | null>,
  { minWidth, maxHeight }: { minWidth: number; maxHeight: number },
): void {
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const anchor = anchorRef.current;
      const box = floatingRef.current;
      if (!anchor || !box) return;
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(Math.max(rect.width, minWidth), window.innerWidth - 2 * EDGE);
      box.style.width = `${width}px`;
      const below = window.innerHeight - rect.bottom - GAP - EDGE;
      const above = rect.top - GAP - EDGE;
      // `scrollHeight` es el alto del contenido aunque haya un máximo puesto; los 2 px son los bordes.
      const wanted = Math.min(box.scrollHeight + 2, maxHeight);
      const up = below < wanted && above > below;
      box.style.maxHeight = `${Math.max(0, Math.min(maxHeight, up ? above : below))}px`;
      box.style.left = `${Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE))}px`;
      box.style.top = up ? "auto" : `${rect.bottom + GAP}px`;
      box.style.bottom = up ? `${window.innerHeight - rect.top + GAP}px` : "auto";
      box.dataset.placement = up ? "top" : "bottom";
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  });
}
