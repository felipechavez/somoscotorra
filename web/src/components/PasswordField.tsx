import { useId, type InputHTMLAttributes } from "react";
import { CheckIcon, CircleIcon } from "./icons";
import { PasswordInput } from "./PasswordInput";
import { PASSWORD_RULES, passwordStrength } from "./passwordPolicy";

interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value"> {
  label: string;
  value: string;
  error?: string | undefined;
}

/** Campo de contraseña nueva: botón para verla, barra de seguridad y lista de requisitos. */
export function PasswordField({ value, ...field }: PasswordFieldProps) {
  const id = useId();
  const { level, label } = passwordStrength(value);
  return (
    <PasswordInput
      {...field}
      value={value}
      aria-describedby={`${id}-strength ${id}-rules`}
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
    </PasswordInput>
  );
}
