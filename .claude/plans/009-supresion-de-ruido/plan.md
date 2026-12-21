# Supresión de ruido: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Rutas relativas a `web/`, salvo que se indique otra cosa. «SDK» es `node_modules/livekit-client/dist/livekit-client.esm.mjs`, versión 2.26.2.

## Hechos del código que condicionan el diseño

### Cliente

- `src/voice/controller.ts:133-134` crea la sala; las dependencias se inyectan por el constructor (`:131-137`).
- El micrófono se abre en `:840`, `:866` y `:896`, y se corta en `:666` y `:706`. `LocalTrackPublished` ya se atiende en `:605-610`.
- `applyLocal` borra `notice` al reactivar el micrófono (`:897-900`): el aviso de la supresión necesita un campo propio.
- Los dispositivos cambian en `:456-466` y `:967-979`. El patrón de `localStorage` tolerante está en `src/voice/devices.ts:9-24`.
- `src/desktop/settingsStore.ts` es el patrón de almacén con `useSyncExternalStore`.
- La interfaz afectada está en `src/voice/VoicePanel.tsx:155-177` y `src/account/VoiceSection.tsx:92-114`.

### LiveKit (leído en el SDK; sin ejecutar)

- **El procesador no puede ir en las opciones de captura.** `createLocalTracks` llama a `setProcessor` con la pista aún sin `AudioContext` (SDK:25943-25951); `createTracks` lo asigna después (SDK:26760), y `setProcessor` lanza sin él (SDK:25092-25094). El micrófono fallaría al abrir.
- Si `init` lanza, `setProcessor` rechaza y la pista original sigue en el emisor (SDK:25085-25125).
- **`restart` no debe lanzar.** Al cambiar de micrófono, el SDK detiene la pista anterior antes de llamar al procesador, y si este falla detiene también la nueva (SDK:24510-24588). Si `processedTrack` queda sin definir, usa la pista original (SDK:24345-24348).
- Silenciar actúa sobre la pista original (SDK:24595) y usa un cerrojo distinto al del procesador (SDK:24956-24978).
- Cambiar de micrófono en silencio aplaza el reinicio hasta reactivarlo (SDK:24429-24432, 24992-24997).
- Una reconexión completa reinicia y vuelve a publicar las pistas (SDK:27628-27673): la conexión del procesador debe ser idempotente.
- `stop()` llama a `destroy()` sin detener la pista procesada (SDK:24617-24633).
- `audioDefaults` activa `noiseSuppression` y `voiceIsolation` (SDK:20685-20693).
- El `AudioContext` del SDK no fija frecuencia (SDK:13664-13672).

### Dependencia (leído en el paquete 0.4.2)

- `RnnoiseWorkletNode` supone 48 kHz (`dist/index.d.ts`). Su retardo es de 512 muestras, unos 10,7 ms, según su código.
- **Compila el WASM dentro del worklet sin avisar del resultado.** Si falla, `process` sigue activo sin escribir salida: silencio indefinido.
- No contiene `eval`, `new Function` ni cargas desde CDN. Las URL del worklet y del `.wasm` las da la aplicación.

### CSP, build y pruebas

- `infra/Caddyfile:75` usa `script-src 'self'`. Lo documentan `infra/Caddyfile:66-74`, `infra/PRODUCCION.md:546-582` y `docs/referencia.md:155`.
- Ni Vite (`vite.config.ts`) ni `index.html` definen CSP: en desarrollo y en las e2e un bloqueo no se ve.
- `desktop/src-tauri/tauri.conf.json:13-15` tiene `csp: null`: la app recibe la CSP de Caddy con la web remota.
- `vite.config.ts` no fija `assetsInlineLimit`. Un worklet pequeño podría incrustarse como `data:` y la CSP lo bloquearía.
- `e2e/voz.spec.ts:255-270` espera que el pitido del micrófono falso marque a quien habla. RNNoise puede eliminar ese tono.
- `e2e/voz.spec.ts:247` y `:311` buscan «Micrófono» por subcadena dentro del panel.

## Elección de la dependencia

Metadatos de npm consultados el 2026-12-20.

| Paquete | Licencia en npm | Última publicación o cambio | Desempaquetado | Decisión |
|---|---|---|---|---|
| `@sapphi-red/web-noise-suppressor` 0.4.2 | MIT | 2026-11-22 | 919 KB | **Elegido**: trae el worklet y una variante SIMD |
| `@shiguredo/noise-suppression` 2025.1.0 | Apache-2.0 | 2026-11-25 | 4,9 MB | Descartado por tamaño; código sin revisar |
| `@jitsi/rnnoise-wasm` 0.2.1 | No consta | 2026-10-29 | 2,1 MB | Descartado por la licencia sin declarar |
| `@timephy/rnnoise-wasm` 1.0.0 | No consta | 2024-08-07 | 2,0 MB | Descartado por antigüedad y licencia |

## Diseño

Cadena: micrófono → RNNoise → puerta → pista procesada → codificación → cifrado → LiveKit.

Archivos nuevos en `src/voice/noise/`:

| Archivo | Función |
|---|---|
| `settings.ts` | Preferencias, `localStorage` y suscripción |
| `gate.ts` | Lógica pura de la puerta |
| `gate.worklet.ts` | `AudioWorkletProcessor` que usa `gate.ts` |
| `processor.ts` | `TrackProcessor`: carga, prueba de arranque, reinicio y cierre |
| `micTest.ts` | Prueba local del micrófono |
| `NoiseControls.tsx` | Interruptor, sensibilidad y medidor |

## 1. Incremento 1: núcleo de audio (T-01 a T-05)

- **Comprobación previa (T-01).** Valida los supuestos con un prototipo que no se conserva. Si alguno falla, se ajusta el plan antes de seguir.
- **Procesador (T-04).** Usa un `AudioContext` propio a 48 kHz, en mono, e ignora el de la sala. `init`:
  1. Crea el contexto y espera a que esté en marcha.
  2. Descarga el `.wasm` (en caché) y ejecuta `WebAssembly.compile` en la página, para detectar un bloqueo de la CSP.
  3. Registra los dos worklets.
  4. **Prueba de arranque:** pasa un ruido interno por RNNoise y espera una salida distinta de cero. Solo entonces conecta el micrófono.
- `init` limpia y lanza si algo falla o pasan 5 s. `restart` conserva contexto y umbral y **nunca lanza**: si falla, deja `processedTrack` sin definir y avisa por `onFailure`. `destroy` es idempotente.
- `processorerror`, o un contexto que se suspende y no se reanuda en 1 s, también llaman a `onFailure`.

## 2. Incremento 2: integración en la llamada (T-06 a T-08)

- La sesión gana `noiseFilter`: `off`, `pending` (sin micrófono publicado o cargando), `active` o `fallback`.
- El procesador se conecta con `setProcessor` en `LocalTrackPublished` del micrófono y al encender el interruptor. Si la pista ya lo tiene, no hace nada.
- Durante la carga se publica el micrófono con la supresión nativa, que solo se apaga cuando el procesador funciona.
- Las operaciones van en una **cola propia**, aparte de la del micrófono, para no retrasar el silencio. Cada una comprueba sala y generación y aplica el último valor deseado.
- `onFailure` encola `stopProcessor`. Llamarlo y esperarlo dentro de `restart` bloquearía el cerrojo del SDK.
- **Supresión nativa en caliente (hallazgo de T-01).** En el micrófono falso de Chromium, `track.applyConstraints` no cambió `getSettings()` (no se probó con un micrófono real) y `track.restartTrack` sí. La vía para apagar y encender la supresión nativa es `restartTrack` con las cuatro opciones (`noiseSuppression`, `voiceIsolation`, `echoCancellation`, `autoGainControl`), que vuelve a llamar a `processor.restart` con la pista nueva y conserva la pista procesada. Con procesador, `track.mediaStreamTrack` es la procesada: la original se guarda antes de `setProcessor`.
- El nivel se publica en una suscripción aparte, fuera de `getSnapshot`.

## 3. Incremento 3: interfaz (T-09 a T-11)

- `NoiseControls` se usa en el panel (interruptor y aviso) y en Configuración (completo), con `useId`.
- «Probar micrófono» reutiliza el procesador con el dispositivo guardado.

## 4. Incremento 4: CSP, e2e, documentación y verificación (T-12 a T-16)

- Se añade `'wasm-unsafe-eval'` en `infra/Caddyfile` y se actualiza la documentación afectada.
- La e2e del indicador de voz apaga la supresión, porque prueba el indicador y no el filtro.

## Archivos afectados

- **Nuevos:** `src/voice/noise/*` y sus pruebas; `e2e/ruido.spec.ts`.
- **Web:** `package.json`, `package-lock.json`, `src/voice/controller.ts`, `src/voice/VoiceContext.tsx`, `src/voice/VoicePanel.tsx`, `src/account/VoiceSection.tsx`, `src/styles.css`, sus pruebas, `e2e/voz.spec.ts` y, si T-01 lo exige, `vite.config.ts`.
- **Infraestructura y documentación:** `infra/Caddyfile`, `infra/PRODUCCION.md`, `docs/referencia.md`, `plan-arquitectura-y-fases.md`, `desktop/README.md` y `AGENTS.md`.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| RNNoise falla y transmite silencio | Compilación previa, prueba de arranque y vuelta a la pista original |
| `restart` falla y deja sin micrófono | Nunca lanza; prueba unitaria específica |
| La puerta corta voces bajas | Umbral bajo, histéresis, retención, medidor y ajuste con voces reales |
| La ganancia automática sube el ruido en las pausas | La puerta mide después de RNNoise; se comprueba a mano |
| RNNoise elimina música o voces no habituales | Interruptor accesible durante la llamada |
| El navegador no cambia la supresión nativa en caliente | T-01 midió que `applyConstraints` no lo cambia en el micrófono falso: se usa `restartTrack` con las cuatro opciones |
| Firefox o Safari no admiten el contexto a 48 kHz con ese micrófono | Vuelta a la supresión nativa |
| La app de escritorio suspende el audio en segundo plano | Comprobación manual y vigilancia del contexto |
| `'wasm-unsafe-eval'` amplía la CSP | Solo permite compilar WebAssembly; `unsafe-eval` sigue prohibido |
| La dependencia tiene un solo mantenedor | Versión exacta y uso aislado en `processor.ts` |
| Conflictos con `feature/keycloak` | Acordar el orden de fusión y repetir la comprobación de la CSP |

**Vuelta atrás:** el interruptor la desactiva por usuario. Para todos, basta cambiar el valor por defecto a `off`; quien ya guardó `on` la conserva.

## Verificación

**Automática** (desde `web/`): `npm run build`, `npm run lint`, `npm test` y `npm run test:e2e`.

**Escenarios e2e:**

| Incremento | Escenarios |
|---|---|
| 1 | No aplica: sin cambios visibles |
| 2 | `voz.spec.ts` y `e2ee.spec.ts` sin regresiones |
| 3 | Activa por defecto; apagar y encender sin cortar; persistencia; sincronía entre panel y Configuración; prueba de micrófono |
| 4 | Sin `AudioWorkletNode` y con `WebAssembly.compile` fallando: aviso y llamada conectada; suite completa |

**CSP:** pila de producción local y escucha de `securitypolicyviolation`, como en `infra/PRODUCCION.md:578-582`. Se prueba con la CSP nueva y con la anterior.

**Manual** (dos personas, con auriculares):
1. Teclado, ventilador y golpes, con la supresión encendida y apagada.
2. Voz baja y finales de palabra con el umbral por defecto.
3. Cambio de micrófono hablando y en silencio.
4. Canal cifrado.
5. CPU en el administrador de tareas del navegador, con y sin supresión, sin otras cargas.
6. Firefox y, si hay equipo, Safari.
7. App de escritorio: push-to-talk sin foco, minimizada y en la bandeja.

**Estado (21-12-2026):** el usuario confirmó la verificación manual con la frase «ya hice la verificacion manual de la supresion de ruido. esta funcionando todo correcto». No detalló cuáles de los siete puntos cubrió: los puntos 5 (CPU), 6 (Firefox y Safari) y 7 (app de escritorio) quedan por confirmar.

## Orden de entrega

Cuatro incrementos en orden, cada uno revisado por `supervisor` con un máximo de dos vueltas; tras dos rechazos se consulta al usuario. El incremento 3 no se publica sin el 4: sin la CSP nueva, producción usaría siempre la supresión nativa y mostraría el aviso.
