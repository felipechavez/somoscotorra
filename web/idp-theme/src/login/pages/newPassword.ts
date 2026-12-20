import { useState, type FormEvent } from "react";
import { meetsPasswordPolicy, PASSWORD_MISMATCH_ERROR, PASSWORD_POLICY_ERROR } from "../../../../src/components/passwordPolicy";

/** Contraseña nueva y su repetición, con la misma comprobación previa al envío que la web. La autoridad es Keycloak. */
export function useNewPassword() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [invalid, setInvalid] = useState<{ password?: string | undefined; confirm?: string | undefined }>({});

  function onSubmit(event: FormEvent) {
    // «Cancelar» envía el formulario sin contraseña.
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    if (submitter?.getAttribute("name") === "cancel-aia") return;
    const found = {
      password: meetsPasswordPolicy(password) ? undefined : PASSWORD_POLICY_ERROR,
      confirm: password === confirm ? undefined : PASSWORD_MISMATCH_ERROR,
    };
    setInvalid(found);
    if (found.password || found.confirm) event.preventDefault();
  }

  return { password, setPassword, confirm, setConfirm, invalid, onSubmit };
}
