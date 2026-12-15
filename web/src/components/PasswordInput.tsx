import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Field } from "./Field";
import { EyeIcon, EyeOffIcon } from "./icons";

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: string;
  error?: string | undefined;
  /** Ayuda bajo el campo (ver `Field`). */
  children?: ReactNode;
}

/** Campo de contraseña con botón para verla. */
export function PasswordInput(field: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <Field
      {...field}
      type={visible ? "text" : "password"}
      // Al verla como texto, que el navegador no la corrija ni la envíe a un corrector ortográfico.
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      trailing={
        <button
          type="button"
          className="ghost password-toggle"
          aria-label="Mostrar contraseña"
          aria-pressed={visible}
          title={visible ? "Ocultar contraseña" : "Mostrar contraseña"}
          // Con el ratón, el foco se queda en el campo.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOffIcon /> : <EyeIcon />}
        </button>
      }
    />
  );
}
