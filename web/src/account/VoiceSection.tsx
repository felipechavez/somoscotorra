import { Room } from "livekit-client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "../components/Alert";
import { Select } from "../components/Select";
import { loadDevice, saveDevice, supportsOutputSelection, type DeviceKind } from "../voice/devices";
import { useVoice } from "../voice/VoiceContext";
import { NoiseFallbackNotice, NoiseMeter, NoiseSensitivity, NoiseToggle, NOISE_OFF_HINT } from "../voice/noise/NoiseControls";
import { createLevelStore, startMicTest, type MicTest } from "../voice/noise/micTest";
import { useNoiseSettings } from "../voice/noise/settings";

interface Option {
  deviceId: string;
  label: string;
}

function toOptions(list: MediaDeviceInfo[], fallback: string): Option[] {
  return list.filter((d) => d.deviceId).map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${fallback} ${i + 1}` }));
}

function DeviceSelect({ label, kind, options, value, onChange }: {
  label: string; kind: DeviceKind; options: Option[]; value: string; onChange: (kind: DeviceKind, deviceId: string) => void;
}) {
  return (
    <div className="field">
      <Select
        label={label}
        value={value}
        disabled={options.length === 0}
        options={[{ value: "", label: "Predeterminado" }, ...options.map((d) => ({ value: d.deviceId, label: d.label }))]}
        onChange={(deviceId) => onChange(kind, deviceId)}
      />
    </div>
  );
}

/**
 * Voz y audio: micrófono y altavoz. La elección se guarda con la misma clave que usa el panel de voz; con una llamada
 * activa se aplica a la sala sin cortarla (`setDevice`, que también la guarda).
 */
export function VoiceSection() {
  const { session, setDevice, subscribeNoiseLevel, getNoiseLevel } = useVoice();
  const inCall = !!session && session.status !== "disconnected";
  const outputSelectable = supportsOutputSelection();
  const [inputs, setInputs] = useState<Option[]>([]);
  const [outputs, setOutputs] = useState<Option[]>([]);
  const [saved, setSaved] = useState<Record<DeviceKind, string>>(() => ({
    audioinput: loadDevice("audioinput") ?? "", audiooutput: loadDevice("audiooutput") ?? "",
  }));

  const { enabled: noiseOn, threshold } = useNoiseSettings();
  const callSource = useMemo(() => ({ subscribe: subscribeNoiseLevel, getSnapshot: getNoiseLevel }), [subscribeNoiseLevel, getNoiseLevel]);
  const store = useMemo(() => createLevelStore(), []);
  const testRef = useRef<MicTest | null>(null);
  const attempt = useRef(0);
  const [testing, setTesting] = useState<"idle" | "starting" | "running">("idle");
  // La prueba solo vale para la combinación (llamada, supresión) con la que empezó: al cambiar vuelve a «idle» de forma
  // explícita (ajuste de estado durante el render), así no puede reaparecer como «running» o «starting» al volver la combinación.
  const scope = `${inCall}|${noiseOn}`;
  const [testScope, setTestScope] = useState(scope);
  if (testScope !== scope) {
    setTestScope(scope);
    setTesting("idle");
  }
  const [testError, setTestError] = useState<string | null>(null);

  function stopTest() {
    attempt.current += 1;
    testRef.current?.stop();
    testRef.current = null;
    store.reset();
    setTesting("idle");
  }

  async function startTest() {
    setTestError(null);
    const mine = ++attempt.current;
    setTesting("starting");
    try {
      const test = await startMicTest({
        deviceId: loadDevice("audioinput"),
        threshold,
        onLevel: (message) => store.set(message),
        onFailure: () => {
          testRef.current = null;
          store.reset();
          setTesting("idle");
          setTestError("La prueba se interrumpió: la supresión de ruido dejó de funcionar.");
        },
      });
      if (mine !== attempt.current) {
        test.stop();
        return;
      }
      testRef.current = test;
      setTesting("running");
    } catch (error) {
      if (mine !== attempt.current) return;
      setTesting("idle");
      const denied = (error as { name?: string }).name === "NotAllowedError" || (error as { name?: string }).name === "SecurityError";
      setTestError(denied
        ? "No se pudo acceder al micrófono. Permítelo para este sitio en los ajustes de tu navegador."
        : "No se pudo medir el nivel: la supresión de ruido no está disponible en este navegador.");
    }
  }

  // La captura de prueba termina al salir de la sección, al entrar a una llamada o al apagar la supresión.
  useEffect(() => () => {
    attempt.current += 1;
    testRef.current?.stop();
    testRef.current = null;
  }, []);
  useEffect(() => {
    if (!inCall && noiseOn) return;
    attempt.current += 1;
    testRef.current?.stop();
    testRef.current = null;
    store.reset();
  }, [inCall, noiseOn, store]);
  useEffect(() => {
    testRef.current?.setThreshold(threshold);
  }, [threshold]);

  // Sin permiso de micrófono el navegador lista los dispositivos sin deviceId ni etiqueta.
  const [needsPermission, setNeedsPermission] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);

  const list = (askPermission: boolean) => Promise.all([
    Room.getLocalDevices("audioinput", askPermission),
    outputSelectable ? Room.getLocalDevices("audiooutput", askPermission) : Promise.resolve([]),
  ]);

  function apply([ins, outs]: MediaDeviceInfo[][]) {
    const options = toOptions(ins ?? [], "Micrófono");
    setInputs(options);
    setOutputs(toOptions(outs ?? [], "Altavoz"));
    setNeedsPermission(options.length === 0);
  }

  useEffect(() => {
    let active = true;
    Promise.all([
      Room.getLocalDevices("audioinput", false),
      outputSelectable ? Room.getLocalDevices("audiooutput", false) : Promise.resolve([]),
    ]).then((result) => {
      if (!active) return;
      const options = toOptions(result[0], "Micrófono");
      setInputs(options);
      setOutputs(toOptions(result[1], "Altavoz"));
      setNeedsPermission(options.length === 0);
    }, () => undefined);
    return () => {
      active = false;
    };
  }, [outputSelectable]);

  async function allowAccess() {
    setPermissionError(null);
    try {
      apply(await list(true));
    } catch {
      setPermissionError("No se pudo acceder al micrófono. Permítelo para este sitio en los ajustes de tu navegador.");
    }
  }

  function change(kind: DeviceKind, deviceId: string) {
    if (inCall) setDevice(kind, deviceId);
    else saveDevice(kind, deviceId || null);
    setSaved((current) => ({ ...current, [kind]: deviceId }));
  }

  return (
    <section aria-labelledby="voice-settings-title">
      <h2 id="voice-settings-title">Voz y audio</h2>
      <DeviceSelect label="Micrófono" kind="audioinput" options={inputs}
        value={inCall ? session.inputId : saved.audioinput} onChange={change} />
      {outputSelectable ? (
        <DeviceSelect label="Altavoz" kind="audiooutput" options={outputs}
          value={inCall ? session.outputId : saved.audiooutput} onChange={change} />
      ) : (
        <p className="hint">Tu navegador no permite elegir el altavoz desde la página: se usa el predeterminado del sistema.</p>
      )}
      {!inCall && needsPermission && (
        <p>
          <button type="button" className="secondary" onClick={() => void allowAccess()}>Permitir acceso al micrófono</button>
        </p>
      )}
      <Alert message={permissionError} />
      {inCall && <Alert message={session.notice} />}
      <h3>Supresión de ruido</h3>
      <NoiseToggle />
      {inCall && <NoiseFallbackNotice noiseFilter={session.noiseFilter} status={session.status} />}
      <NoiseSensitivity />
      {inCall ? (
        <NoiseMeter
          source={callSource}
          threshold={threshold}
          mode={session.muted || session.deafened ? "muted" : session.noiseFilter === "active" ? "live" : "idle"}
          idleText="Sin medición: la supresión de ruido no está activa en la llamada."
        />
      ) : (
        <>
          <NoiseMeter source={store} threshold={threshold} mode={testing === "running" ? "live" : "idle"} idleText={noiseOn ? "Pulsa «Probar micrófono» para ver el nivel." : NOISE_OFF_HINT} />
          <p>
            {testing === "running" ? (
              <button type="button" className="secondary" onClick={stopTest}>Detener prueba</button>
            ) : (
              <button type="button" className="secondary" disabled={!noiseOn || testing === "starting"} onClick={() => void startTest()}>Probar micrófono</button>
            )}
          </p>
          <Alert message={testError} />
        </>
      )}
      <p className="hint">
        {inCall ? "El cambio se aplica a la llamada actual sin cortarla." : "Se usará la próxima vez que entres en un canal de voz."}
      </p>
    </section>
  );
}
