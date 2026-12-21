import { Select } from "../components/Select";
import type { VoiceSession } from "./controller";
import { supportsOutputSelection, type DeviceKind } from "./devices";
import { NoiseToggle } from "./noise/NoiseControls";

const NO_DEVICES = [{ value: "", label: "Predeterminado" }];
const toOptions = (devices: VoiceSession["inputs"]) => devices.map((d) => ({ value: d.deviceId, label: d.label }));

/** Ajustes de audio del panel de voz expandido: supresión de ruido, micrófono y altavoz. */
export function AudioSettings({ session, setDevice }: { session: VoiceSession; setDevice: (kind: DeviceKind, deviceId: string) => void }) {
  return (
    <>
      <NoiseToggle />
      <div className="field">
        <Select
          label="Micrófono"
          value={session.inputId}
          options={session.inputs.length === 0 ? NO_DEVICES : toOptions(session.inputs)}
          disabled={session.inputs.length === 0}
          onChange={(deviceId) => setDevice("audioinput", deviceId)}
        />
      </div>
      {supportsOutputSelection() ? (
        <div className="field">
          <Select
            label="Altavoz"
            value={session.outputId}
            options={session.outputs.length === 0 ? NO_DEVICES : toOptions(session.outputs)}
            disabled={session.outputs.length === 0}
            onChange={(deviceId) => setDevice("audiooutput", deviceId)}
          />
        </div>
      ) : (
        <p className="hint">Tu navegador no permite elegir el altavoz desde la página: se usa el predeterminado del sistema.</p>
      )}
    </>
  );
}
