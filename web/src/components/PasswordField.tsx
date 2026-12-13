import { useId, useState, type InputHTMLAttributes } from "react";
import { Field } from "./Field";
import { CheckIcon, CircleIcon, EyeIcon, EyeOffIcon } from "./icons";
import { PASSWORD_RULES, passwordStrength } from "./passwordPolicy";

interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value"> {
  label: string;
  value: string;
  error?: string | undefined;
}

/** Campo de contraseña nueva: botón para verla, barra de seguridad y lista de requisitos. */
export function PasswordField({ value, ...field }: PasswordFieldProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const { level, label } = passwordStrength(value);
  return (
    <Field
      {...field}
      value={value}
      type={visible ? "text" : "password"}
      // Al verla como texto, que el navegador no la corrija ni la envíe a un corrector ortográfico.
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      aria-describedby={`${id}-strength ${id}-rules`}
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
    >
      <div className="password-strength" data-level={level}>
        <div className="password-bar" aria-hidden="true">
          {[1, 2, 3, 4].map((segment) => (
            <span key={segment} className={segment <= level ? "on" : undefined} />
          ))}
        </div>
        <p id={`${id}-strength`}>
          <span className="visually-hidden">Seguridad de la contraseña: </span>
          {label || <span className="visually-hidden">sin evaluar</span>}
        </p>
      </div>
      <span id={`${id}-rules-title`} hidden>Requisitos de la contraseña</span>
      {/* Con aria-label, la descripción del campo leería solo ese nombre y no los requisitos. */}
      <ul className="password-rules" id={`${id}-rules`} aria-labelledby={`${id}-rules-title`}>
        {PASSWORD_RULES.map((rule) => {
          const met = rule.test(value);
          return (
            <li key={rule.id} className={met ? "met" : undefined}>
              {met ? <CheckIcon size={14} /> : <CircleIcon size={14} />}
              <span>{rule.label}</span>
              <span className="visually-hidden">{met ? " (cumplido)" : " (pendiente)"}</span>
            </li>
          );
        })}
      </ul>
    </Field>
  );
}
