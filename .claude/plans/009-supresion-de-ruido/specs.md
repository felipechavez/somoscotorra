# Supresión de ruido: especificaciones

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

Rutas relativas a `web/`, salvo que se indique otra cosa. «Supresión» es el conjunto de RNNoise y puerta de ruido; «supresión nativa», la del navegador.

## Requisitos funcionales

### RF-01 Activa por defecto

**Criterios de aceptación**

- Dado un navegador compatible sin preferencia guardada, cuando el usuario entra a un canal y publica el micrófono, entonces la supresión queda activa.
- El procesador se aplica solo a la pista del micrófono, nunca a la de pantalla.
- Dado que entra silenciado o con push-to-talk, cuando abre el micrófono por primera vez, entonces la supresión se aplica en ese momento.

### RF-02 Interruptor en el panel de voz

**Criterios de aceptación**

- «Dispositivos de audio» contiene el interruptor «Supresión de ruido», que refleja la preferencia.
- Dado el interruptor en el panel y en Configuración a la vez, cuando cambia uno, entonces cambia el otro sin recargar.
- El panel muestra el aviso de RF-10 aunque el bloque esté plegado.

### RF-03 Configuración > Voz y audio

**Criterios de aceptación**

- La sección muestra el interruptor, el control «Sensibilidad de entrada» y el medidor.
- Con la supresión apagada, la sensibilidad está deshabilitada y se explica que actúa la del navegador.
- Con una llamada activa, el medidor usa el micrófono de la llamada.
- Dado que no hay llamada, cuando pulsa «Probar micrófono», entonces el medidor se mueve sin publicar ni reproducir audio.
- Cuando detiene la prueba, sale de la sección o entra a una llamada, entonces la captura de prueba termina.

### RF-04 Preferencia guardada

| Clave | Valor | Si falta o no es válido |
|---|---|---|
| `somoscotorra.voice.noiseSuppression` | `on` u `off` | `on` |
| `somoscotorra.voice.gateThreshold` | entero de −80 a −20 | −50 |

**Criterios de aceptación**

- Tras recargar, se conservan el interruptor y la sensibilidad.
- Un número fuera de rango se ajusta al límite más cercano; un texto no numérico da −50.
- Con `localStorage` bloqueado, los controles funcionan durante la sesión y nada falla.

### RF-05 Cambios en caliente

**Criterios de aceptación**

- Dada una llamada activa, cuando cambia el interruptor, entonces se aplica sin desconectar, sin volver a publicar y sin alterar el silencio.
- Cuando mueve la sensibilidad, entonces la puerta usa el valor nuevo sin recrear el procesador.
- Tras varios cambios rápidos, el estado final es el último pedido.

### RF-06 Puerta de ruido

Actúa después de RNNoise.

**Criterios de aceptación**

- La puerta abre cuando el nivel supera el umbral y solo empieza a cerrar por debajo del umbral menos 6 dB.
- Una pausa inferior a 200 ms no la cierra.
- Abre en 5 ms y cierra en 150 ms con una rampa, sin saltos bruscos de amplitud.
- Con −80 dB está siempre abierta.

### RF-07 Medidor de nivel

**Criterios de aceptación**

- Muestra el nivel que la puerta compara con el umbral, la marca del umbral y si se transmite.
- Se actualiza unas 20 veces por segundo sin pasar por el estado general de la sesión.
- Con el micrófono silenciado indica que no hay señal por estar silenciado.

### RF-08 Supresión nativa

**Criterios de aceptación**

- Con la supresión activa, la pista pide `noiseSuppression` y `voiceIsolation` a `false`, y `echoCancellation` y `autoGainControl` a `true`.
- La nativa no se apaga hasta que el procesador funciona.
- Al apagar la supresión, o si falla, las cuatro opciones vuelven a `true`.

### RF-09 Continuidad

**Criterios de aceptación**

- La supresión y el umbral se conservan al cambiar de micrófono (también estando silenciado), al silenciar y reactivar, al ensordecer, con push-to-talk y tras una reconexión.
- Al cambiar de canal o volver a entrar, se aplica de nuevo.
- Dado que el procesador aún carga, cuando el usuario silencia, entonces el micrófono se corta sin esperar.
- Dado que el procesador falla al cambiar de micrófono, entonces el micrófono nuevo sigue transmitiendo con la supresión nativa.
- Al salir se cierran el `AudioContext` y las pistas del procesador.

### RF-10 Vuelta a la supresión del navegador

Causas: sin AudioWorklet o WebAssembly, fallo de carga o compilación, `AudioContext` que no arranca, RNNoise sin salida, más de 5 s de preparación o error durante la llamada.

**Criterios de aceptación**

- En todos los casos se publica la pista original con la supresión nativa.
- El panel y Configuración muestran «No se pudo activar la supresión de ruido: se usa la del navegador.».
- El fallo no cambia el silencio, no activa «solo escuchando» ni corta la llamada.
- La preferencia sigue en `on`, y se reintenta al volver a entrar o al apagar y encender.
- Nunca se publica la salida de un procesador que no haya superado la prueba de arranque.

### RF-11 Canales cifrados

**Criterios de aceptación**

- Dado un canal cifrado, cuando entra con la supresión activa, entonces los demás lo descifran y su pista consta como cifrada.
- Si el cifrado no está activo, no se publica nada, igual que hoy.

### RF-12 CSP

**Criterios de aceptación**

- `script-src` pasa a `'self' 'wasm-unsafe-eval'`. No se añade `unsafe-eval` ni cambia otra directiva.
- Los worklets y el `.wasm` son archivos de `/assets/` del mismo origen, no URL `data:` ni `blob:`.
- Con la CSP de producción, entrar con la supresión activa no produce violaciones nuevas.
- Con la CSP anterior, la llamada funciona según RF-10.

### RF-13 App de escritorio

**Criterios de aceptación**

- La supresión funciona en WebView2 sin cambiar el código de `desktop/`.
- Con la ventana sin foco, minimizada u oculta en la bandeja, push-to-talk transmite voz procesada.

## Requisitos no funcionales

### RNF-01 Rendimiento

**Criterios de aceptación**

- El consumo no sube más de 5 puntos de un núcleo respecto a la supresión apagada, medido en el equipo del usuario.
- El worklet y el `.wasm` solo se descargan si se va a usar la supresión.

### RNF-02 Privacidad

**Criterios de aceptación**

- No se guardan, registran ni envían audio, niveles ni preferencias.
- La consola no recibe mensajes propios con datos del usuario o sus dispositivos.

### RNF-03 Dependencia

**Criterios de aceptación**

- `package.json` añade solo `@sapphi-red/web-noise-suppressor` en versión exacta.
- Ningún recurso se carga desde una CDN.
- Las licencias quedan en `docs/referencia.md`.

### RNF-04 Pruebas existentes

**Criterios de aceptación**

- `npm run build`, `npm run lint`, `npm test` y las e2e pasan.
- Los selectores actuales siguen siendo únicos: dentro del panel, ningún control nuevo lleva «Micrófono» en su nombre.

### RNF-05 Accesibilidad

**Criterios de aceptación**

- El interruptor y la sensibilidad se usan con teclado y tienen nombre accesible; la sensibilidad anuncia el valor en decibelios.
- El medidor no genera anuncios continuos, y «se transmite» no depende solo del color.
- Los `id` no se repiten con el panel y Configuración visibles a la vez.

### RNF-06 Alcance técnico

**Criterios de aceptación**

- Sin cambios en `api/`, en el código de `desktop/` ni en el contrato de voz.
