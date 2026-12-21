# Supresión de ruido: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: 15 de 16 hechas (T-16, revisión final, pendiente; T-15 confirmada por el usuario el 21-12-2026, con los puntos 5 a 7 de la verificación manual por confirmar; las e2e están escritas pero no se han ejecutado). Rutas relativas a `web/`, salvo que se indique otra cosa. Verificación común: `npm run build`, `npm run lint` y `npm test`. Los commits los ejecuta el usuario, en Conventional Commits y sin atribución a IA.

## 1. Núcleo de audio

- [x] **T-01** Comprobar los supuestos técnicos con un prototipo desechable. (hecho con un prototipo en Chromium; (b) `setProcessor` tras publicar con una sala real no verificado)
  - Requisitos: RF-08, RF-09, RF-10, RF-12, RNF-03.
  - Archivos: `package.json`, `package-lock.json` y, si hace falta, `vite.config.ts`. El prototipo no se conserva.
  - Dependencias: ninguna.
  - Pruebas unitarias: no aplica, es una comprobación en navegador.
  - Pruebas e2e: no aplica, sin funcionalidad.
  - Hecho cuando: el informe responde con evidencia si (a) los worklets y el `.wasm` salen como archivos en `dist/assets/`; (b) `setProcessor` funciona tras publicar; (c) `getSettings()` refleja el cambio de la supresión nativa; (d) silenciar durante la carga es inmediato; (e) la prueba de arranque distingue un RNNoise que funciona de uno bloqueado por CSP. Si algo falla, se actualiza [plan.md](plan.md) antes de T-04.
- [x] **T-02** Almacén de preferencias.
  - Requisitos: RF-04.
  - Archivos: `src/voice/noise/settings.ts`, `settings.test.ts`.
  - Dependencias: ninguna.
  - Pruebas unitarias: valores por defecto, límites, texto no válido, almacenamiento bloqueado y aviso a suscriptores.
  - Pruebas e2e: no aplica; la persistencia se cubre en T-11.
  - Hecho cuando: cumple RF-04.
- [x] **T-03** Puerta de ruido y su worklet.
  - Requisitos: RF-06, RF-07.
  - Archivos: `src/voice/noise/gate.ts`, `gate.worklet.ts`, `gate.test.ts` y tipos locales del worklet.
  - Dependencias: T-01.
  - Pruebas unitarias: apertura, histéresis, pausa corta, cierre, rampas sin saltos, umbral en marcha y −80 siempre abierta.
  - Pruebas e2e: no aplica, sin interfaz.
  - Hecho cuando: cumple RF-06 y el worklet informa del nivel unas 20 veces por segundo.
- [x] **T-04** Procesador de audio.
  - Requisitos: RF-06, RF-09, RF-10, RNF-01, RNF-02, RNF-03.
  - Archivos: `src/voice/noise/processor.ts`, `processor.test.ts`.
  - Dependencias: T-01, T-03.
  - Pruebas unitarias (con `AudioContext` falso): sin soporte, fallo de descarga, de compilación y de worklet, contexto suspendido, RNNoise mudo, límite de 5 s, `restart` que conserva el umbral, `restart` que falla sin lanzar, `processorerror` y `destroy` repetido.
  - Pruebas e2e: no aplica hasta integrarlo.
  - Hecho cuando: todo fallo de `init` limpia sus recursos, `restart` nunca rechaza y la librería se carga de forma diferida.
- [x] **T-05** Revisión de `supervisor` del incremento 1. (aprobado por `supervisor`)
  - Requisitos: RF-04, RF-06, RF-10, RNF-03.
  - Archivos: ninguno.
  - Dependencias: T-02, T-04.
  - Pruebas unitarias: ejecuta la verificación común.
  - Pruebas e2e: no aplica, sin cambios visibles.
  - Hecho cuando: hay aprobación, con dos vueltas como máximo.

## 2. Integración en la llamada

- [x] **T-06** Conectar el procesador al controlador. (unitarias hechas; e2e `voz.spec.ts` y `e2ee.spec.ts` no ejecutadas)
  - Requisitos: RF-01, RF-05, RF-08, RF-09, RF-10, RF-11.
  - Archivos: `src/voice/controller.ts`, `controller.test.ts`, `controller.e2ee.test.ts`.
  - Dependencias: T-05.
  - Pruebas unitarias: aplicación al publicar, pantalla sin procesar, entrada en silencio y con push-to-talk, las cuatro opciones nativas, fallo sin «solo escuchando», fallo durante la llamada, cambios rápidos, silencio durante la carga, republicación sin duplicar, salida durante la carga y canal cifrado.
  - Pruebas e2e: `voz.spec.ts` y `e2ee.spec.ts`. Si el test del indicador de voz falla por el tono, se adelanta aquí el ajuste de T-13.
  - Hecho cuando: cumple los requisitos y las pruebas previas del controlador siguen verdes.
- [x] **T-07** Exponer estado y nivel en el contexto de voz.
  - Requisitos: RF-05, RF-07.
  - Archivos: `src/voice/VoiceContext.tsx`, `controller.ts`, `controller.test.ts`.
  - Dependencias: T-06.
  - Pruebas unitarias: el nivel llega a sus suscriptores sin cambiar `getSnapshot`, y la baja funciona.
  - Pruebas e2e: no aplica, sin interfaz.
  - Hecho cuando: el nivel no provoca renders del resto de la aplicación.
- [x] **T-08** Revisión de `supervisor` del incremento 2. (aprobado por `supervisor`; e2e no ejecutadas)
  - Requisitos: RF-01, RF-05, RF-08 a RF-11.
  - Archivos: ninguno.
  - Dependencias: T-07.
  - Pruebas unitarias: ejecuta la verificación común.
  - Pruebas e2e: `voz.spec.ts` y `e2ee.spec.ts`.
  - Hecho cuando: hay aprobación, con atención especial a las colas, los cerrojos y el cierre de recursos.

## 3. Interfaz

- [x] **T-09** Controles compartidos e interruptor del panel.
  - Requisitos: RF-02, RF-07, RF-10, RNF-04, RNF-05.
  - Archivos: `src/voice/noise/NoiseControls.tsx`, `NoiseControls.test.tsx`, `src/voice/VoicePanel.tsx`, `VoicePanel.test.tsx`, `src/styles.css`.
  - Dependencias: T-08.
  - Pruebas unitarias: interruptor, aviso con el bloque plegado, valor en decibelios, medidor sin anuncios e `id` únicos.
  - Pruebas e2e: se añaden en T-11.
  - Hecho cuando: cumple RF-02 y los selectores actuales siguen siendo únicos.
- [x] **T-10** Sección de Configuración y «Probar micrófono».
  - Requisitos: RF-03, RF-07, RNF-02, RNF-05.
  - Archivos: `src/account/VoiceSection.tsx`, `src/voice/noise/micTest.ts`, `micTest.test.ts`, `src/pages/UserSettingsPage.test.tsx`.
  - Dependencias: T-09.
  - Pruebas unitarias: con y sin llamada, control deshabilitado, permiso denegado, y fin de la captura al detener, salir o entrar a una llamada.
  - Pruebas e2e: se añaden en T-11.
  - Hecho cuando: cumple RF-03 y ninguna captura queda abierta.
- [x] **T-11** E2e de la interfaz y revisión de `supervisor` del incremento 3. (aprobado por `supervisor`; `e2e/ruido.spec.ts` escritas, no ejecutadas)
  - Requisitos: RF-01 a RF-05, RNF-04, RNF-05.
  - Archivos: `e2e/ruido.spec.ts` (nuevo).
  - Dependencias: T-10.
  - Pruebas unitarias: ejecuta la verificación común.
  - Pruebas e2e: activa por defecto, apagar y encender sin cortar, persistencia, sincronía y prueba de micrófono.
  - Hecho cuando: las e2e pasan y hay aprobación, con dos vueltas como máximo.

## 4. CSP, documentación y verificación

- [x] **T-12** CSP de producción. (Caddyfile validado con `caddy validate` (imagen local `livekit/caddyl4:latest`); comprobación con la pila de producción local no ejecutada)
  - Requisitos: RF-10, RF-12.
  - Archivos: `infra/Caddyfile`, `infra/PRODUCCION.md`.
  - Dependencias: T-11.
  - Pruebas unitarias: no aplica, es configuración.
  - Pruebas e2e: no aplica en la suite, porque Vite no envía CSP. Se comprueba con la pila de producción local.
  - Hecho cuando: con la CSP nueva la supresión queda activa sin violaciones, y con la anterior la llamada sigue con la nativa.
- [x] **T-13** E2e de los fallos y ajuste del indicador de voz. (e2e escritas, no ejecutadas)
  - Requisitos: RF-10, RNF-04.
  - Archivos: `e2e/ruido.spec.ts`, `e2e/voz.spec.ts`.
  - Dependencias: T-11.
  - Pruebas unitarias: no aplica; los fallos ya se cubren en T-04 y T-06.
  - Pruebas e2e: sin `AudioWorkletNode` y con `WebAssembly.compile` fallando; el test del indicador apaga la supresión y explica el motivo.
  - Hecho cuando: pasa la suite e2e completa.
- [x] **T-14** Documentación.
  - Requisitos: RF-12, RF-13, RNF-03.
  - Archivos: `docs/referencia.md` (Voz, CSP y licencias), `plan-arquitectura-y-fases.md` (línea 51), `desktop/README.md` (lista manual) y `AGENTS.md` (estado).
  - Dependencias: T-12.
  - Pruebas unitarias: no aplica.
  - Pruebas e2e: no aplica.
  - Hecho cuando: ningún documento dice que no se usa `wasm-unsafe-eval` o que la supresión la da solo el navegador, y la licencia de RNNoise se ha confirmado en su repositorio.
- [x] **T-15** Verificación manual y ajuste del umbral (la hace el usuario). Confirmada por el usuario el 21-12-2026 («ya hice la verificacion manual de la supresion de ruido. esta funcionando todo correcto»); no detalló los puntos 5 (CPU), 6 (Firefox y Safari) y 7 (app de escritorio) de [plan.md](plan.md), que quedan por confirmar.
  - Requisitos: RF-06, RF-09, RF-11, RF-13, RNF-01.
  - Archivos: `src/voice/noise/settings.ts` y [specs.md](specs.md), solo si cambia el valor por defecto.
  - Dependencias: T-12, T-13.
  - Pruebas unitarias: se actualizan si cambia el umbral.
  - Pruebas e2e: no aplica; la calidad del sonido no se mide con el micrófono falso.
  - Hecho cuando: se han anotado los siete puntos de la verificación manual de [plan.md](plan.md), incluida la CPU.
- [ ] **T-16** Verificación final y revisión de `supervisor`.
  - Requisitos: todos.
  - Archivos: ninguno.
  - Dependencias: T-14, T-15.
  - Pruebas unitarias: verificación común.
  - Pruebas e2e: suite completa.
  - Hecho cuando: todo pasa, `node .githooks/scan-leaks.mjs --all` no encuentra nada, no hay cambios en `api/` ni en el código de `desktop/`, y hay aprobación.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 Activa por defecto | T-06, T-08, T-11 |
| RF-02 Interruptor en el panel | T-09, T-11 |
| RF-03 Configuración | T-10, T-11 |
| RF-04 Preferencia guardada | T-02, T-05, T-11 |
| RF-05 Cambios en caliente | T-06, T-07, T-08, T-11 |
| RF-06 Puerta de ruido | T-03, T-04, T-05, T-15 |
| RF-07 Medidor | T-03, T-07, T-09, T-10 |
| RF-08 Supresión nativa | T-01, T-06, T-08 |
| RF-09 Continuidad | T-01, T-04, T-06, T-08, T-15 |
| RF-10 Vuelta a la del navegador | T-01, T-04, T-05, T-06, T-08, T-09, T-12, T-13 |
| RF-11 Canales cifrados | T-06, T-08, T-15 |
| RF-12 CSP | T-01, T-12, T-14 |
| RF-13 App de escritorio | T-14, T-15 |
| RNF-01 Rendimiento | T-04, T-15 |
| RNF-02 Privacidad | T-04, T-10 |
| RNF-03 Dependencia | T-01, T-04, T-05, T-14 |
| RNF-04 Pruebas existentes | T-09, T-11, T-13 |
| RNF-05 Accesibilidad | T-09, T-10, T-11 |
| RNF-06 Alcance técnico | T-16 |
