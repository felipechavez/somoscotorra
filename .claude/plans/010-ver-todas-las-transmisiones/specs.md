# Ver todas las transmisiones: especificaciones

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

«Mirar» una transmisión es tener abierto su visor. La propia es una vista previa local y no se suscribe a nada.

## Requisitos funcionales

### RF-01 Mirar varias a la vez

**Criterios de aceptación**

- Dado que se mira la transmisión de A, cuando se pulsa «Ver» en la de B, entonces se ven las dos y la de A no se interrumpe.
- «Ver» del listado de canales también añade. Si aún no se está en el canal, entra y abre esa transmisión cuando aparece.
- Pedir una transmisión que ya se mira, o que no existe, no cambia nada.

### RF-02 «Ver todas»

**Criterios de aceptación**

- Con dos o más transmisiones aparece «Ver todas»; con una o ninguna, no.
- Cuando se pulsa, entonces se abre un visor por cada transmisión del canal, incluida la vista previa propia.
- Las que ya se miraban no se vuelven a suscribir.
- Si ya se miran todas, el botón está deshabilitado.

### RF-03 Dejar de ver

**Criterios de aceptación**

- «Dejar de ver», en el visor o en la lista, cierra solo esa transmisión y suelta su vídeo y su audio.
- Mirando dos o más aparece «Dejar de ver todas», que las cierra; el micrófono de los participantes sigue suscrito.

### RF-04 Visores

**Criterios de aceptación**

- Cada visor muestra su título, «Cargando la transmisión…» hasta que llega el vídeo, «Pantalla completa» (si el navegador la admite) y «Dejar de ver».
- El visor de una transmisión ajena con audio tiene además «Escuchar» o «Silenciar»; la propia y las que no comparten audio, no.
- El visor que suena se distingue con un texto, no solo con color. Ensordecido no hay marca, aunque la elección se conserva.
- «Pantalla completa» amplía solo ese visor.
- Si se cierra el visor que está en pantalla completa, se sale de ella; si se cierra otro, no.
- Con una sola transmisión mirada, la vista tiene el aspecto anterior.

### RF-05 Cuadrícula adaptable

**Criterios de aceptación**

- Con varias transmisiones, los visores se reparten en columnas según el ancho y pasan a una sola si no caben dos.
- A 360, 800 y 1280 px de ancho, con dos visores, la página no desborda en horizontal.

### RF-06 Suscripción

**Criterios de aceptación**

- Se suscribe el vídeo de todas las transmisiones miradas y el audio de pantalla de una como máximo, la que se escucha.
- Cambiar lo que se escucha no vuelve a suscribir ningún vídeo ni micrófono.
- «Ver todas» no cambia lo que se escucha. «Ver» da el audio a la que abre, salvo que no comparta audio y ya suene otra; si no suena ninguna, queda elegida aunque su pista llegue después.
- Si la que suena termina o se deja de ver, no suena ninguna hasta que se elija otra.
- Ensordecer silencia todos los audios, también los que llegan después. El audio que llega tarde de una pista ya soltada no suena.

### RF-07 Transmisiones que empiezan o terminan

**Criterios de aceptación**

- Con la vista abierta, cuando empieza otra, entonces aparece sola y sin audio. Con la vista cerrada no se suscribe nada.
- Dado que se miran varias, cuando una termina, entonces se cierra solo su visor y las demás siguen sin volver a suscribirse.

### RF-08 Canales cifrados

**Criterios de aceptación**

- En un canal cifrado, «Ver» y «Ver todas» nunca suscriben una pista que no conste como cifrada.
- Un audio de pantalla sin cifrar en un canal cifrado no se ofrece: sin «con audio», «Escuchar» ni «Con sonido».

### RF-09 Limpieza

**Criterios de aceptación**

- Al salir, cambiar de canal, perder la sala o ser expulsado, no queda ninguna transmisión mirada ni ningún vídeo o audio de pantalla activo.

### RF-10 Vista previa inmediata

**Criterios de aceptación**

- Al abrir la vista de transmisiones se ven todas las disponibles, incluida la propia, sin audio; si ya sonaba una, sigue.
- Lo cerrado a mano («Dejar de ver», «Dejar de ver todas») no se reabre mientras la vista siga abierta; si esa persona deja de compartir y vuelve, cuenta como nueva. «Ver» y «Ver todas» las recuperan.
- «Ver» del listado abre la vista con todas y da el audio a la elegida.
- Al volver al chat se dejan de ver todas menos la que se escucha; al reabrir se muestran todas otra vez.
- Mientras la vista no está en pantalla (otro servidor, ajustes, inicio) ocurre lo mismo y no se suscribe nada solo; al volver sigue siendo la vista elegida.
- Una reconexión completa de LiveKit no reabre lo cerrado a mano. Quien deja de compartir y vuelve a empezar cuenta como nuevo.
- Abrir sola una transmisión no cambia lo que se escucha ni cancela un «Ver» pendiente.

## Requisitos no funcionales

### RNF-01 Accesibilidad

**Criterios de aceptación**

- Cada visor y sus botones tienen un nombre accesible que incluye a quién pertenece la transmisión.
- Todo se puede usar con el teclado.

### RNF-02 Estabilidad de la interfaz

**Criterios de aceptación**

- Si las transmisiones miradas no cambian, `watching` conserva la misma referencia.
- Cerrar un visor no vuelve a enganchar el vídeo de los demás.

### RNF-03 Alcance técnico

**Criterios de aceptación**

- Sin cambios en `api/`, `infra/` ni `desktop/`, sin dependencias nuevas y sin cambios en el contrato de voz.

### RNF-04 Pruebas y documentación

**Criterios de aceptación**

- `npm run build`, `npm run lint` y `npm test` pasan, igual que las e2e de pantalla, cifrado y moderación.
- `docs/referencia.md` describe la vista con varias transmisiones.
