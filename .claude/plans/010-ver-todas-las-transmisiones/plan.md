# Ver todas las transmisiones: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Rutas relativas a `web/`, salvo que se indique otra cosa. Las líneas son las del commit de partida, `a910d65`; se consultan con `git show a910d65:web/<ruta>`.

## Hechos del código que condicionan el diseño

- `watching: string | null` está en la sesión (`src/voice/controller.ts:55-56`) y se vacía con `NO_SCREEN` (`:78-80`) al fallar o reiniciar la sala.
- `watch(userId | null)` sustituye a la transmisión anterior (`:422-432`).
- `syncSubscriptions` compara a cada participante con el único `watching` y exige `isEncrypted` en canales cifrados (`:732-744`). Solo llama a `setSubscribed` si cambia lo deseado (`:739`), así que las que siguen no se resuscriben.
- `syncStreams` abre `pendingWatch` cuando aparece la transmisión y deja de mirar la que termina (`:781-791`).
- Los vídeos, los elementos `<video>` y los audios ya se guardan en mapas (`:106-110`): admiten varias transmisiones sin cambios.
- Ensordecer se aplica a todos los audios, también a los que llegan después (`:566-571`).
- La sala usa `adaptiveStream` y `dynacast` (`:134`), con capas de 360p y 720p (`src/voice/screen.ts:29-33`): un visor pequeño puede recibir una capa menor.
- `StreamStage` tiene un solo `<video>`, un solo estado de pantalla completa y, al desmontarse, sale de ella mirando la clase `stage-viewer` (`src/voice/StreamStage.tsx:9-28`). Con varios visores hay que comparar el elemento concreto.
- `watchFrom` usa `watch` si ya se está en el canal y `join(target, userId)` si no (`src/voice/VoiceContext.tsx:213-219`).
- Las e2e localizan el vídeo por `stream-video` y los botones por «Dejar de ver» y «Pantalla completa» (`e2e/pantalla.spec.ts:24`, `:187`, `:324`). Los nombres accesibles nuevos deben empezar por esos textos.

## 1. Incremento único (T-01 a T-07)

**Controlador (T-01).** `watching` pasa a `readonly string[]`, en el orden en que se eligen.

| Operación | Efecto |
|---|---|
| `watch(userId)` | Añade una |
| `unwatch(userId)` | Quita una |
| `watchAll()` | Añade las que faltan, incluida la propia |
| `unwatchAll()` | Quita todas y olvida `pendingWatch` |
| `listen(userId \| null)` | Escucha una de las miradas (nunca la propia) o ninguna |

`listening: string | null` guarda la única que suena. `wantsSubscription` pide el vídeo de las miradas y el audio de pantalla solo de `listening`.

`syncStreams` quita solo las que terminaron y conserva el mismo array si nada cambia.

**Vista abierta (T-08).** El controlador guarda `stageOpen` en la sesión y las cerradas a mano. `syncStreams` añade las que faltan solo con la vista abierta; `openStage` y `closeStage` sustituyen al estado de React. `join` con una transmisión pedida abre la vista. `StreamStage` avisa con `attachStage` de que está en pantalla; sin ella no se mira nada solo y al desmontarse (en diferido, por StrictMode) se sueltan los vídeos no escuchados. Lo cerrado a mano se guarda por emisión (trackSid remoto o pista local), así una reconexión no lo reabre.

**Contexto (T-02).** Expone las cinco operaciones. `watchFrom` no cambia de forma: ahora añade.

**Vista (T-03).** `StreamStage` pinta un `StreamViewer` por transmisión mirada, con `key` por usuario. Cada visor gestiona su vídeo y su pantalla completa. Al cerrarse, sale de pantalla completa solo si era el suyo.

**Estilos (T-03).** Con un visor, el contenedor no altera el diseño actual. Con varios, cuadrícula con columnas automáticas de ancho mínimo limitado al 100 % del contenedor.

**E2e y documentación (T-04, T-05).** Se describen en [tasks.md](tasks.md).

## Archivos afectados

- **Código:** `src/voice/controller.ts`, `src/voice/screen.ts`, `src/voice/VoiceContext.tsx`, `src/voice/StreamStage.tsx`, `src/styles.css`.
- **Pruebas:** `src/voice/controller.test.ts`, `src/voice/controller.e2ee.test.ts`, `src/voice/screen.test.ts`, `src/voice/VoicePanel.test.tsx` (tipo de `watching`), `src/voice/StreamStage.test.tsx` (nuevo), `e2e/pantalla.spec.ts`.
- **Documentación:** `docs/referencia.md:140-142`.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| Muchas transmisiones consumen red y CPU | Solo se suscribe lo que se mira y `adaptiveStream` ajusta la capa al tamaño; se comprueba a mano. Sin límite por ahora |
| Silenciar y volver a escuchar muy seguido puede dejar la pista sin reproducir | Si el SDK aún la conserva, se vuelve a enganchar; se comprueba a mano |
| Al volver al chat o salir de la vista, el audio elegido sigue sonando y su pista sigue suscrita | Los demás vídeos se sueltan; «Silenciar» antes de salir lo suelta todo |
| Una reconexión completa de LiveKit retira a los participantes | Con la vista abierta se vuelven a ver, menos las cerradas a mano; el audio elegido se pierde (ya ocurría) |
| En un canal cifrado, una transmisión sin cifrar deja su visor en «Cargando…» (ya ocurría con «Ver») | No se suscribe, que es lo exigido; la lista de participantes ya avisa de que emite sin cifrar |
| Dos personas con el mismo nombre visible dan visores con el mismo nombre accesible | El nombre no es único en la API. Se acepta: también pasa hoy en la lista |
| La cuadrícula desborda en pantallas estrechas | E2e con dos visores a 360, 800 y 1280 px |

**Vuelta atrás:** revertir el cambio en `web/`. No hay datos ni contratos que migrar.

## Verificación

**Automática** (desde `web/`): `npm run build`, `npm run lint`, `npm test` y las e2e `pantalla.spec.ts`, `e2ee.spec.ts` y `moderacion.spec.ts`. Las e2e necesitan la pila local con LiveKit.

**Escenario e2e nuevo:** A y B comparten y C mira.
1. C pulsa «Ver todas» y los dos vídeos avanzan.
2. A 360, 800 y 1280 px, la página no desborda en horizontal.
3. A deja de compartir: se cierra su visor y el vídeo de B sigue avanzando.

Otro escenario (T-08) comprueba que abrir la vista muestra los vídeos, que uno nuevo aparece solo, que uno cerrado no se reabre y que al volver al chat no se recibe vídeo.

El mismo escenario comprueba que «Ver todas» no añade audios de pantalla, que «Escuchar» añade solo uno, que cambiar de una a otra sigue dejando uno y que «Dejar de ver todas» quita los visores.

**Manual** (la hace el usuario, con dos personas compartiendo):
1. «Ver todas», «Ver» y «Dejar de ver», incluida la vista previa propia.
2. Pantalla completa de cada visor.
3. «Escuchar» y «Silenciar» con dos pantallas con audio, cambiar de una a otra y ensordecer.
4. Aspecto con una transmisión, sin cambios respecto a antes.
5. Canal cifrado.
6. Fluidez del equipo con todas abiertas.

## Orden de entrega

Un solo incremento, revisado por `supervisor` con un máximo de dos vueltas; tras dos rechazos se consulta al usuario. Después, la comprobación manual del usuario.
