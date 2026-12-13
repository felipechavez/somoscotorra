import { useId, type InputHTMLAttributes, type ReactNode } from "react";

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string | undefined;
  hint?: string;
  /** Control dentro del campo, a la derecha del texto. */
  trailing?: ReactNode;
  /** Ayuda bajo el campo; para que se anuncie, pasa sus id en `aria-describedby`. */
  children?: ReactNode;
}

export function Field({ label, error, hint, trailing, children, "aria-describedby": extra, ...input }: FieldProps) {
  const id = useId();
  const describedBy = [error ? `${id}-error` : "", hint ? `${id}-hint` : "", extra].filter(Boolean).join(" ") || undefined;
  const control = <input id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...input} />;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {trailing ? <div className="field-control">{control}{trailing}</div> : control}
      {hint && <p className="hint" id={`${id}-hint`}>{hint}</p>}
      {children}
      {error && <p className="field-error" id={`${id}-error`}>{error}</p>}
    </div>
  );
}
