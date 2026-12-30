import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ApiError } from "../../api/errors";
import { Alert } from "../../components/Alert";
import { Field } from "../../components/Field";
import { SpeakerIcon } from "../../components/icons";
import { Modal } from "../../components/Modal";
import { MAX_NAME_LENGTH, nameFromFile, SOUND_EMOJIS } from "./names";
import { prepareSound, SoundFileError, UNREADABLE_TEXT, type PreparedSound } from "./prepareSound";
import { UNKNOWN_RESULT_TEXT, unknownResult, UPLOADING_TEXT, type UploadSound } from "./upload";

const seconds = (ms: number) => (ms / 1000).toLocaleString("es", { maximumFractionDigits: 1 });

interface Props {
  upload: UploadSound;
  onAdded: () => void;
  /** También mientras sube: la petición no se retira. */
  onClose: () => void;
}

/** Alta de un sonido: el archivo se prepara al elegirlo y solo se envía el WAV resultante. */
export function AddSoundDialog({ upload, onAdded, onClose }: Props) {
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<PreparedSound | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Síncrono: dos envíos seguidos llegan antes de que se pinte `busy`.
  const sending = useRef(false);
  /** Solo cuenta el último archivo elegido, y nada de lo pendiente si el diálogo ya no está. */
  const choice = useRef(0);
  const mounted = useRef(true);
  const proposed = useRef("");
  const submitRef = useRef<HTMLButtonElement>(null);
  const emojiName = useId();
  const uploadingId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const apiError = error instanceof ApiError ? error : null;
  const audioError = fileError ?? apiError?.field("audio");
  const nameError = apiError?.field("name");
  const emojiError = apiError?.field("emoji");

  // Tras un rechazo, el foco va al primer campo con error para que se lea junto a él.
  useEffect(() => {
    if (!(error instanceof ApiError) || !error.hasFieldErrors) return;
    const selector = error.field("audio") ? "input[type=file]" : error.field("name") ? "input[type=text]" : "input[type=radio]:checked";
    formRef.current?.querySelector<HTMLElement>(selector)?.focus();
  }, [error]);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const current = ++choice.current;
    setPrepared(null);
    setFileError(null);
    setError(null);
    setPreparing(!!file);
    if (!file) return;
    // No pisa lo que haya escrito quien lo añade.
    const proposal = nameFromFile(file.name);
    const previous = proposed.current;
    proposed.current = proposal;
    setName((typed) => (typed === "" || typed === previous ? proposal : typed));
    try {
      const result = await prepareSound(file);
      if (mounted.current && current === choice.current) setPrepared(result);
    } catch (failure) {
      if (mounted.current && current === choice.current) setFileError(failure instanceof SoundFileError ? failure.message : UNREADABLE_TEXT);
    }
    if (mounted.current && current === choice.current) setPreparing(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current || !prepared) return;
    sending.current = true;
    // El archivo y los iconos se desactivan: si uno tenía el foco (Enter), pasa al botón para no perderlo.
    if ((document.activeElement as HTMLInputElement | null)?.type?.match(/^(file|radio)$/)) submitRef.current?.focus();
    setBusy(true);
    setError(null);
    try {
      await upload({ name, emoji, audio: prepared.audio }, () => mounted.current);
      if (mounted.current) onAdded();
    } catch (failure) {
      if (!mounted.current) return;
      sending.current = false;
      setBusy(false);
      setError(unknownResult(failure) ? new Error(UNKNOWN_RESULT_TEXT) : failure instanceof Error ? failure : new Error("No se pudo añadir el sonido."));
    }
  }

  const fieldMessages = [audioError, nameError, emojiError].filter(Boolean).join(" ");
  return (
    <Modal title="Añadir sonido" onClose={onClose}>
      <form ref={formRef} className="add-sound" onSubmit={submit} noValidate>
        <Field
          label="Archivo de audio"
          type="file"
          accept="audio/*"
          hint="Cualquier audio de hasta 10 MB. Se usan sus primeros 5 segundos."
          error={audioError}
          disabled={busy}
          aria-describedby={busy ? uploadingId : undefined}
          onChange={(e) => void choose(e)}
        />
        {/* La misma línea para todo: otra más movería los botones justo bajo el segundo clic de un doble clic. */}
        <p className="hint add-sound-status" id={uploadingId} role="status">
          {busy
            ? UPLOADING_TEXT
            : preparing
            ? "Preparando el audio…"
            : prepared
              ? `Audio preparado: ${seconds(prepared.durationMs)} s${prepared.trimmed ? " (recortado)" : ""}.`
              : null}
        </p>
        <Field
          label="Nombre"
          type="text"
          value={name}
          maxLength={MAX_NAME_LENGTH}
          autoComplete="off"
          readOnly={busy}
          error={nameError}
          onChange={(e) => setName(e.target.value)}
        />
        <fieldset className="sound-emojis">
          <legend>Icono (opcional)</legend>
          <div>
            {SOUND_EMOJIS.map(([value, label]) => (
              <label key={label} className="sound-emoji" title={label}>
                <input type="radio" name={emojiName} aria-label={label} checked={emoji === value} disabled={busy} onChange={() => setEmoji(value)} />
                <span aria-hidden="true">{value ?? <SpeakerIcon />}</span>
              </label>
            ))}
          </div>
          {emojiError && <p className="field-error">{emojiError}</p>}
        </fieldset>
        {/* Cada error se ve junto a su campo; aquí se anuncia, también si el foco ya estaba en él. */}
        {fieldMessages && <p className="visually-hidden" role="alert">{fieldMessages}</p>}
        {error && !apiError?.hasFieldErrors && <Alert message={error.message} />}
        <div className="actions">
          {/* Con lo enviado ya no se puede «cancelar»: solo cerrar. */}
          <button type="button" className="secondary" onClick={onClose}>{busy ? "Cerrar" : "Cancelar"}</button>
          {/* `aria-disabled` y no `disabled`: el foco no se pierde mientras se sube. */}
          <button ref={submitRef} type="submit" disabled={!prepared} aria-disabled={busy || undefined}>{busy ? "Subiendo…" : "Añadir"}</button>
        </div>
      </form>
    </Modal>
  );
}
