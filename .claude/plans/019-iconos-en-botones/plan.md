# Iconos en los botones: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Rutas relativas a `web/`, salvo que se indique otra cosa. Las líneas son las del commit de partida, `fc55587`.

## Hechos del código que condicionan el diseño

### Botones afectados

Los quince tienen `aria-label` y ninguno tiene `title`.

| Nº | Botón | Dónde | ¿Cambia con el estado? |
|---|---|---|---|
| 1 | Renombrar canal | `src/pages/ServerView.tsx:71` | No. Se ve «Editar», pero se llama «Renombrar …» |
| 2 | Borrar canal | `src/pages/ServerView.tsx:72` | No |
| 3 | Editar mensaje | `src/chat/MessageItem.tsx:136` | No |
| 4 | Borrar mensaje | `src/chat/MessageItem.tsx:137` | No |
| 5 | Escuchar o silenciar | `src/voice/StreamStage.tsx:106-108` | Sí, según `listening` |
| 6 | Pantalla completa | `src/voice/StreamStage.tsx:111` | Solo `aria-pressed`; el nombre es fijo |
| 7 | Dejar de ver (visor) | `src/voice/StreamStage.tsx:113` | No |
| 8 | Ver, vista previa o dejar de ver (lista) | `src/voice/StreamStage.tsx:48-50` | Sí, según `isWatched` y `local` |
| 9 | Ver (participante) | `src/voice/VoiceParticipants.tsx:100` | No |
| 10 | Silenciar en el servidor o quitar silencio | `src/voice/VoiceParticipants.tsx:107-115` | Sí, según `serverMuted` |
| 11 | Desconectar | `src/voice/VoiceParticipants.tsx:116-118` | No |
| 12 | Cortar pantalla | `src/voice/VoiceParticipants.tsx:120-122` | No |
| 13 | Expulsar | `src/pages/MembersDrawer.tsx:26` | No |
| 14 | Vetar | `src/pages/MembersDrawer.tsx:27` | No |
| 15 | Cerrar aviso | `src/pages/AppLayout.tsx:148` | No |

- **Deshabilitado:** solo los botones 10 a 12, todos a la vez, mientras hay una acción en curso (`VoiceParticipants.tsx:61`, `:67`). Su texto no cambia. No existe ningún «Borrando…»: el diálogo de confirmación solo deshabilita su botón (`src/components/Dialogs.tsx:48`).
- **Confirmación:** los botones 2, 4, 13 y 14 abren un diálogo. Los botones 11 y 12 actúan al primer clic (`VoiceParticipants.tsx:65-77`).

### Por qué se tapa el contador

`.channel-actions` está superpuesto a la fila (`src/styles.css:427`). Al pasar el ratón, la cabecera de la sala reserva 7rem a la derecha para que quepan (`:431`). Falla por tres motivos:

1. **La barra estrecha no tiene sitio para esa reserva.** Hasta 60rem (960 px) de ventana, la barra mide 13rem (`:829`). Dentro de la cabecera quedan 154 px y, con 112 reservados, 42. El icono, los huecos y el contador no se encogen, así que se salen por la derecha y acaban debajo de los botones. El candado de los canales cifrados suma otros 30 px.
2. **La reserva es un número fijo, justo para el texto.** «Editar» y «Borrar» miden 117 px. En la barra de 272 px quedan 4 px libres. En los canales de texto, con 7,5rem reservados (`:430`), los botones ya pisan 3 px del contador.
3. **Al salir el ratón, los dos cambios no van a la vez.** El relleno desaparece al instante y los botones tardan 0,15 s en desvanecerse (`:427`). En ese intervalo quedan encima del contador. Este punto sale de leer el CSS; no se ha medido.

Medidas hechas en Chromium con `src/styles.css` y un HTML que reproduce la fila, no con la app en marcha. Es la distancia entre el contador y los botones; en negativo, lo tapan.

| Fila | Con texto (hoy) | Con iconos de 28 px |
|---|---|---|
| Voz, barra de 272 px | 4 px | 13 px |
| Voz, barra de 208 px, 1 participante | 1,5 px | 13 px |
| Voz, barra de 208 px, 12 participantes | −5 px | 13 px |
| Voz cifrada, barra de 208 px, 1 participante | −28,5 px | 13 px |
| Voz cifrada, barra de 208 px, 12 participantes | −35 px | 13 px |
| Texto, barra de 272 px, con no leídos | −3 px | 14 px |
| Texto, barra de 208 px, con no leídos y menciones | −31 px | 14 px |

La columna de iconos usa 4rem de reserva en voz y 5rem en texto. La reserva se repite en tres sitios: con ratón o foco (`:430-431`), sin ratón (`:842-843`) y hasta 40rem (`:866-867`).

### Estilos

- `button.icon` (`:158-160`) lo usan también botones que conservan el texto: «Reintentar» y «Descartar» (`src/chat/ChatChannel.tsx:307-308`), «Quitar» (`src/chat/Composer.tsx:205`) y «Ahora no» (`src/desktop/UpdateNotice.tsx:49`). No se puede cambiar esa regla: hace falta una clase aparte.
- `.voice-participants button.icon` (`:692`) fija relleno y 22,4 px de alto, y pesa lo mismo que una regla `button.icon.icon-only`. Como va después, ganaría.
- `.stage-toolbar button` (`:714`) y `.stream-list button` (`:718`) solo afectan a los botones 5 a 8. Se pueden cambiar directamente. `.stage-actions button` (`:705`) es de «Ver todas» y «Dejar de ver todas» y no se toca.
- La clase `danger` pinta el fondo de rojo (`:152-153`), así que no sirve para un icono rojo sobre fondo neutro.
- El mensaje reserva 5rem a la derecha (`:601`): dos iconos (60 px) caben; los 117 px de texto no cabían.
- Contraste calculado: `--danger` da 4,82:1 sobre `--surface-3` (fondo del botón) y 4,68:1 sobre `--surface-4` (con el ratón encima). `--text` da más de 11:1 en ambos.

### Pruebas

- **Ningún selector actual depende del texto visible de estos botones.** Playwright los busca por rol y nombre accesible en `canales`, `chat`, `pantalla`, `e2ee`, `moderacion` y `miembros`. Vitest hace lo mismo en `StreamStage.test.tsx`, `VoiceParticipants.test.tsx` y `MembersDrawer.test.tsx`. No hay `getByText` ni `getByTitle` sobre ellos.
- Sí dependen del **inicio** del `aria-label`: `e2e/pantalla.spec.ts:187`, `:231` y `:489`, `e2e/e2ee.spec.ts:134` y `:252`. Y del **final**: `e2e/moderacion.spec.ts:76` (`/en el servidor$/`).
- Un `<title>` dentro del `svg` contaría como texto y podría duplicar resultados de `getByText`, como en `e2e/capturas.spec.ts:49`. Los iconos nuevos no lo llevan.
- `e2e/miembros.spec.ts:59` pulsa «Expulsar a …» en Ajustes del servidor, no en el cajón. El cajón lo cubre `e2e/moderacion.spec.ts:134` y `:166-174`.
- Nada comprueba hoy que el contador no se tape. jsdom no calcula posiciones, así que hace falta una e2e.

## 1. Canales, mensajes y transmisiones (T-01 a T-07)

**Base (T-01, T-02).** `npm ci`, comprobación de partida, los cinco iconos y dos clases en la sección 2 de `styles.css`:

| Clase | Efecto |
|---|---|
| `icon-only` | Cuadrado de 1,75rem, sin relleno, icono centrado |
| `icon-danger` | Icono en `--danger`; no cambia el fondo |

**Canales (T-03).** Los dos botones pasan a icono. En `styles.css`, la reserva baja a 4rem en voz y 5rem en texto, en los tres sitios donde se repite. El fundido se aplica solo al aparecer.

**Mensajes (T-04).** Los dos botones pasan a icono. No hace falta tocar el espacio del mensaje.

**Transmisiones (T-05).** Los cuatro botones de `StreamStage` pasan a icono y conservan la clase `secondary`. Las reglas de `.stage-toolbar button` y `.stream-list button` pasan a un cuadrado de 2rem. En cada botón con estados, una sola variable da el texto de `aria-label` y de `title`.

**E2e (T-06).** Prueba nueva en `canales.spec.ts`, descrita en Verificación.

## 2. Moderación y avisos (T-08 a T-15)

**Iconos (T-08).** Los cuatro restantes.

**Participantes (T-09).** Los cuatro botones pasan a icono. El grupo «Moderar a …» sigue en su propia línea. La regla `.voice-participants button.icon` desaparece, porque ya no quedan botones con texto dentro.

**Miembros (T-10) y aviso (T-11).** Cambio directo de texto a icono. Con los botones 10 a 14 en icono, `.voice-mod button.icon, .member-mod button.icon` (`styles.css:738`) ya no hace nada y se quita.

**E2e y documentación (T-12, T-13).** Se ejecutan las e2e afectadas y se ajusta `docs/referencia.md`.

## Ajustes de CSS no previstos

Surgieron al implementar, al medir en Chromium con la app en Vite y la API simulada.

- `.voice-participants .voice-who { min-width: 4.75rem; }` (incremento 2): «Ver» en icono es más estrecho, dejaba de saltar de línea y el nombre del participante quedaba en 3 px con la ventana a 900 px.
- `.members .member-mod { min-width: 5.5rem; justify-content: flex-end; }` (incremento 2): los dos iconos (68 px) son más estrechos que la etiqueta «Administrador» (78 px), que asomaba cortada junto a ellos.
- `min-height: 0` en `.stage-toolbar button` y `.stream-list button` (incremento 1): sin él, el `min-height` global dejaba los botones en 32 × 40 px en vez de 32 × 32.

## Archivos afectados

| Archivo | Incremento |
|---|---|
| `src/components/icons.tsx` | 1 y 2 |
| `src/styles.css` | 1 y 2 |
| `src/pages/ServerView.tsx` | 1 |
| `src/chat/MessageItem.tsx` | 1 |
| `src/voice/StreamStage.tsx` | 1 |
| `src/voice/VoiceParticipants.tsx` | 2 |
| `src/pages/MembersDrawer.tsx` | 2 |
| `src/pages/AppLayout.tsx` | 2 |

- **Pruebas:** `src/components/icons.test.tsx` (nuevo), `ServerView.test.tsx`, `MessageItem.test.tsx`, `StreamStage.test.tsx`, `VoiceParticipants.test.tsx`, `MembersDrawer.test.tsx`, `AppLayout.test.tsx`, `e2e/canales.spec.ts` y `e2e/moderacion.spec.ts`.
- **Documentación:** `docs/referencia.md` (raíz del repositorio), líneas 141, 142 y 145.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| Un clic por error en «Desconectar» o «Cortar pantalla», que no piden confirmación y ahora son más pequeños | Color rojo, dibujo propio y 4 px de separación. Añadir un diálogo queda como pregunta abierta |
| Sin ratón no hay `title`: en pantallas táctiles solo queda el dibujo | Iconos habituales y nombre accesible completo. Borrar, expulsar y vetar siguen pidiendo confirmación con texto |
| El micrófono tachado de «Silenciar en el servidor» se confunde con el icono de estado «Silenciado» | El botón lleva fondo y va en otra línea; el estado va en rojo, sin fondo, junto al nombre |
| Expulsar y vetar se confunden entre sí | Dibujos distintos, y el diálogo dice qué va a pasar |
| Una regla de CSS que va después anula `icon-only` | T-02, T-05 y T-09 indican qué reglas cambiar, y la e2e mide el tamaño real |
| En la barra de 208 px, un canal cifrado con 12 participantes deja unos 9 px para el nombre mientras se ven los botones | Hoy no deja nada. Sin ratón ni foco, el nombre se ve como siempre |
| Las e2e no arrancan en este worktree: no tiene `infra/.env`, y otra copia puede ocupar el puerto 5173 | Usar la pila que ya esté levantada y `E2E_PORT`. Si no se pueden ejecutar, se dice y la tarea queda sin marcar |

**Vuelta atrás:** revertir el cambio en `web/`. No hay datos ni contratos que migrar.

## Verificación

**Automática**, desde `web/`, en cada incremento: `npm run build`, `npm run lint` y `npm test`.

**E2e del incremento 1:** `canales.spec.ts`, `chat.spec.ts`, `pantalla.spec.ts` y `capturas.spec.ts`. Escenario nuevo, «los botones de fila no tapan el contador»:

1. El propietario abre un servidor con un canal de texto y uno de voz cifrado. No hace falta LiveKit: con la sala vacía, el contador muestra 0.
2. A 1280, 900 y 390 px de ancho, pasa el ratón por cada fila y mide la distancia entre el contenido y los botones: al menos 8 px.
3. Aparta el ratón, lleva el foco a «Renombrar …» y repite la medida.
4. Comprueba que cada botón mide al menos 28 × 28 px.

El paso 2 debe fallar con el código de partida en el canal de voz a 900 px. Así se sabe que la prueba detecta el problema.

**E2e del incremento 2:** `moderacion.spec.ts`, `miembros.spec.ts`, `pantalla.spec.ts`, `e2ee.spec.ts`, `voz.spec.ts` y `chat.spec.ts`. En `moderacion.spec.ts`, tras el veto, el afectado cierra el aviso con «Cerrar aviso».

**Entorno de las e2e:** la pila de docker compose, con LiveKit para las de voz y pantalla, `AUTH_COOKIE_SECURE=false` y `RATE_LIMITING_ENABLED=false` solo en local.

**Manual** (la hace el usuario):

1. Que cada icono se entienda sin leer la ayuda.
2. Que los rojos se distingan sin llamar demasiado la atención.
3. La ventana a unos 900 px de ancho, con un canal de voz cifrado.
4. Recorrido con el tabulador por un canal, un mensaje, el visor y el cajón de miembros.

## Orden de entrega

1. Incremento 1, con revisión de `supervisor`.
2. Incremento 2, con revisión de `supervisor`.
3. Comprobación manual del usuario.

Cada revisión admite dos vueltas como máximo; tras dos rechazos se consulta al usuario. Los commits los ejecuta el usuario. Cada incremento se puede integrar por separado.
