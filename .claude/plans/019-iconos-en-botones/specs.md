# Iconos en los botones: especificaciones

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

Rutas relativas a `web/src/`, salvo que se indique otra cosa. En los nombres, `{…}` es un valor variable. Un «botón de solo icono» cumple siempre RNF-01 a RNF-04, aunque el requisito no lo repita.

## Requisitos funcionales

### RF-01 Editar y borrar en canales

En `pages/ServerView.tsx:71-72`, los botones de cada fila de canal, de texto y de voz, pasan a solo icono.

| Texto actual | `aria-label` (no cambia) | Icono |
|---|---|---|
| Editar | `Renombrar {canal}` | Lápiz |
| Borrar | `Borrar {canal}` | Papelera, en rojo |

**Criterios de aceptación**

- Dado un Admin, cuando pasa el ratón por un canal o lleva el foco a su fila, entonces ve los dos iconos.
- Cuando pulsa el lápiz, se abre «Renombrar canal». Cuando pulsa la papelera, se abre la confirmación «Borrar canal». Los dos diálogos conservan sus textos.
- Dado un Member, entonces los botones no existen en el DOM, como ahora.

### RF-02 Editar y borrar en mensajes

En `chat/MessageItem.tsx:136-137`.

| Texto actual | `aria-label` (no cambia) | Icono |
|---|---|---|
| Editar | `Editar mensaje` | Lápiz |
| Borrar | `Borrar mensaje` | Papelera, en rojo |

**Criterios de aceptación**

- Los botones aparecen con el ratón o el foco en el mensaje, como ahora, y no tapan su texto. El mensaje reserva 80 px a la derecha.
- Dado un mensaje ajeno y sin permiso de moderación, entonces no hay botones. Dado un moderador, solo ve la papelera.
- El editor del mensaje conserva «Cancelar» y «Guardar» con texto.

### RF-03 Botones del visor de transmisiones

En `voice/StreamStage.tsx:106-113`.

| Texto actual | `aria-label` (no cambia) | Icono |
|---|---|---|
| Escuchar | `Escuchar la transmisión de {nombre}` | Altavoz |
| Silenciar | `Silenciar la transmisión de {nombre}` | Altavoz tachado |
| Pantalla completa | `Pantalla completa de {la transmisión de {nombre} \| tu pantalla}` | Expandir; contraer si está activa |
| Dejar de ver | `Dejar de ver {la transmisión de {nombre} \| tu pantalla}` | Ojo tachado |

**Criterios de aceptación**

- Dado un visor con audio que no suena, cuando se pulsa el altavoz, entonces el mismo botón pasa a llamarse «Silenciar la transmisión de …», cambia de icono y conserva el foco.
- La marca escrita «Con sonido» se mantiene.
- Dada la pantalla completa inactiva, el botón tiene `aria-pressed="false"`, el icono de expandir y el `title` igual a su `aria-label`.
- Dada la pantalla completa activa, tiene `aria-pressed="true"`, el icono de contraer y el `title` «Salir de pantalla completa». Su `aria-label` no cambia.
- «Ver todas» y «Dejar de ver todas» conservan su texto y su aspecto.

### RF-04 Ver y dejar de ver en la lista de transmisiones

En `voice/StreamStage.tsx:48-50`. Un solo botón con tres estados.

| Texto actual | `aria-label` (no cambia) | Icono |
|---|---|---|
| Ver | `Ver la transmisión de {nombre}` | Ojo |
| Vista previa | `Ver vista previa de tu pantalla` | Ojo |
| Dejar de ver | `Dejar de ver {la transmisión de {nombre} \| tu pantalla}` | Ojo tachado |

**Criterios de aceptación**

- Dada una transmisión que no se mira, cuando se pulsa el ojo, entonces se abre su visor, y el botón cambia de nombre, de `title` y de icono sin perder el foco.
- La fila conserva el nombre, «En vivo» y «con audio» como texto.

### RF-05 El contador del canal no queda tapado

Los botones de fila no pueden cubrir el contador de participantes (`.voice-room-count`), ni el de no leídos ni la insignia de menciones de los canales de texto.

**Criterios de aceptación**

- Dado un Admin y un canal de voz cifrado, con ventanas de 1280, 900 y 390 px de ancho, cuando el ratón está sobre la fila, entonces el borde derecho del contador queda al menos 8 px a la izquierda del grupo de botones. Se comprueba con `getBoundingClientRect`.
- Se cumple lo mismo cuando la fila tiene el foco del teclado y el ratón está fuera.
- En un canal de texto, a los mismos anchos, el contenido del enlace termina al menos 8 px antes del grupo de botones.
- Dado que el ratón sale de la fila, entonces los botones desaparecen al instante, porque el contador vuelve a su sitio en ese momento. Al aparecer pueden conservar el fundido.
- Sin ratón ni foco en la fila, el contador está donde está hoy.
- Sin ratón (`hover: none`) y a 40rem o menos, los botones están siempre visibles y tampoco tapan el contador.

### RF-06 Acciones sobre los participantes de voz

En `voice/VoiceParticipants.tsx:100-123`.

| Texto actual | `aria-label` (no cambia) | Icono |
|---|---|---|
| Ver | `Ver la transmisión de {nombre}` | Ojo |
| Silenciar en el servidor | `Silenciar a {nombre} en el servidor` | Micrófono tachado |
| Quitar silencio | `Quitar silencio de servidor a {nombre}` | Micrófono |
| Desconectar | `Desconectar a {nombre} de la voz` | Colgar, en rojo |
| Cortar pantalla | `Cortar la pantalla de {nombre}` | Pantalla tachada, en rojo |

**Criterios de aceptación**

- Dado un moderador, cuando silencia a alguien, entonces el botón pasa a «Quitar silencio de servidor a …» y cambia de icono al llegar el nuevo estado de voz.
- Dada una acción en curso, entonces todos los botones de moderación de la lista están deshabilitados y conservan su icono, su nombre y su `title`. El botón «Ver» sigue habilitado, como ahora.
- Si la API rechaza la acción, se muestra el mismo aviso de error que hoy y los botones se vuelven a habilitar.
- Los iconos de estado (silenciado, ensordecido, silenciado por un moderador, cifrado) no cambian, ni los estados escritos bajo el nombre.
- Quien no es moderador no ve el grupo «Moderar a {nombre}».

### RF-07 Expulsar y vetar en el cajón de miembros

En `pages/MembersDrawer.tsx:26-27`.

| Texto actual | `aria-label` (no cambia) | Icono |
|---|---|---|
| Expulsar | `Expulsar a {nombre}` | Persona con un signo menos, en rojo |
| Vetar | `Vetar a {nombre}` | Círculo con una barra, en rojo |

**Criterios de aceptación**

- Cada icono abre su diálogo de confirmación, que conserva sus textos y sus botones «Expulsar» y «Vetar».
- No hay botones sobre uno mismo, sobre el propietario ni sobre un rol igual o superior, como ahora.
- En Ajustes del servidor (`pages/SettingsPage.tsx:228-233`), «Expulsar» y «Vetar» siguen con texto.

### RF-08 Cerrar el aviso global

En `pages/AppLayout.tsx:148`, el texto «Cerrar» pasa al icono de cerrar que ya existe. El `aria-label` sigue siendo `Cerrar aviso`.

**Criterios de aceptación**

- Dado el aviso de que se ha borrado un servidor o de una expulsión, cuando se pulsa la «×», entonces el aviso desaparece.
- El aviso conserva `role="status"` y su texto.
- El aviso de actualización de escritorio no cambia.

### RF-09 Iconos nuevos

En `components/icons.tsx`, con el mismo componente `Glyph` que los actuales.

- Incremento 1: `PencilIcon`, `TrashIcon`, `SpeakerOffIcon`, `FullscreenIcon` y `FullscreenExitIcon`.
- Incremento 2: `MicOffIcon`, `ScreenOffIcon`, `UserMinusIcon` y `BanIcon`.
- Se reutilizan `EyeIcon`, `EyeOffIcon`, `SpeakerIcon`, `MicIcon`, `HangUpIcon` y `CloseIcon`.

**Criterios de aceptación**

- Heredan el color (`currentColor`), aceptan `size` y se dibujan en un `viewBox` de 24 × 24.
- Llevan `aria-hidden="true"` y no contienen `<title>`.
- `package.json` y `package-lock.json` no cambian.

## Requisitos no funcionales

### RNF-01 Nombre accesible y ayuda

- Los quince botones tienen hoy un `aria-label` propio, así que ninguno depende de su texto visible. No hay que añadir ninguno.
- El `aria-label` y el `title` salen del mismo valor, con la única excepción de la pantalla completa activa (RF-03).
- Los botones no contienen texto, tampoco oculto.

**Criterios de aceptación**

- Una prueba unitaria comprueba en cada botón que su nombre accesible es el de las tablas, que su `title` es el esperado, que contiene un `svg` y que su `textContent` está vacío.
- Las pruebas de Vitest y Playwright que ya existen pasan sin cambiar sus selectores.

### RNF-02 Teclado y foco

**Criterios de aceptación**

- Todos los botones se alcanzan con el tabulador, en el mismo orden que hoy, y se activan con Intro y Espacio.
- El contorno de foco (`styles.css:892`) se ve entero, también dentro del visor y del cajón, que recortan lo que sobresale.
- Los botones de fila que están ocultos se muestran al recibir el foco.

### RNF-03 Zona pulsable

**Criterios de aceptación**

- En filas y avisos, cada botón mide al menos 28 × 28 px. En el visor y la lista de transmisiones, 32 × 32 px.
- Entre dos botones contiguos hay al menos 4 px.

### RNF-04 Contraste, acciones destructivas y estado deshabilitado

**Criterios de aceptación**

- Cada icono tiene un contraste mínimo de 3:1 con el fondo del botón, en reposo y con el ratón encima (WCAG 1.4.11).
- Borrar, expulsar, vetar, desconectar y cortar pantalla van en `--danger`; editar, ver y silenciar, no.
- Los dibujos de expulsar, vetar y desconectar son distintos entre sí.
- Un botón deshabilitado conserva su icono y su `title`, con la opacidad de siempre. Hoy ninguno de los quince cambia de texto mientras trabaja, así que no se pierde ningún aviso.

### RNF-05 Sin efectos fuera del alcance

**Criterios de aceptación**

- «Reintentar», «Descartar», «Quitar» y «Ahora no», que comparten la clase `icon`, se ven igual que antes.
- No hay cambios en `api/`, `infra/` ni `desktop/`, ni en las dependencias.
- `npm run build`, `npm run lint` y `npm test` pasan en `web/`.
