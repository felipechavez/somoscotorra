/** Botón «Cancelar» de las acciones iniciadas desde la app (`kc_action`); va dentro del formulario de la página. */
export function CancelAction({ show }: { show: boolean | undefined }) {
  if (!show) return null;
  return (
    <button type="submit" name="cancel-aia" value="true" className="secondary">
      Cancelar
    </button>
  );
}
