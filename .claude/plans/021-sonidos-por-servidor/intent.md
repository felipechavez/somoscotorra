# Panel de sonidos por servidor: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Escribir estos cuatro documentos no implementa nada: guían una implementación posterior, en la rama `feature/sonidos-por-servidor`. El número 021 lo fijó el usuario, porque 018, 019 y 020 están en otras ramas; el 022 también está en uso (`fix/aviso-falso-de-microfono`).

Petición del usuario, del 29-12-2026:

> /sdd Panel de sonidos personalizado por servidor en la llamada de voz. Usa el número de plan 021 (018, 019 y 020 están en otras ramas).
> Petición original: «me gustaria agregar algo asi.. un panel de sonidos personalizado por servidor», con una captura de un panel emergente «Sonidos» abierto desde la barra de la llamada: volumen, interruptor, rejilla de botones con icono y nombre, y «Añadir» (cualquier archivo de audio, se usan sus 5 primeros segundos).
> Decidido por el usuario: solo los administradores del servidor añaden y borran sonidos; al pulsar uno lo oyen todos los del canal de voz, y cada persona puede bajar el volumen o apagarlos solo para sí; sin sonidos de serie, el panel empieza vacío.
> Propuesta técnica por validar: endpoint de reproducción que compruebe que el usuario está en el canal de voz (estado en Redis) y emita un evento de SignalR; cada cliente lo reproduce en local. No usar pistas ni mensajes de datos de LiveKit (el token lleva CanPublishData=false y la fuente microphone es única).
> Puntos a resolver: patrón de subida de AvatarEndpoints.cs (validación por firma, cola de borrado, también al borrar el servidor); recorte a 5 s en el cliente y límite comprobado en la API; cuota de sonidos por servidor; límite de frecuencia al reproducir; comportamiento al ensordecer y con silencio de moderador; la CSP no tiene media-src, así que `<audio>` con S3 o blob: queda bloqueado (alternativa por probar: fetch + decodeAudioData); en canales E2EE el servidor vería qué sonido se pulsa.

La captura no se ha visto al escribir el plan: solo su descripción en la petición.

## Problema

- En la llamada solo suenan los avisos fijos de `web/public/sounds/` (entrar, salir, silenciarse y volver a hablar). No hay forma de poner un sonido para todos.
- No existe ningún recurso de audio por servidor: ni tabla, ni subida, ni permisos.
- La CSP de producción impide el camino fácil, un `<audio>` que apunte a S3. En desarrollo no se nota, porque Vite no envía CSP.

## Objetivo

Un botón «Sonidos» en la barra de la llamada abre un panel con los sonidos del servidor. Al pulsar uno, lo oyen todos los que están en ese canal de voz.

## Resultado esperado

- En `api/`: biblioteca de sonidos por servidor (listar, añadir, borrar y descargar), endpoint de reproducción y dos eventos de SignalR.
- En `web/`: panel con volumen, interruptor y rejilla; para los administradores, además, «Añadir» y «Quitar».
- Sin cambios en `desktop/`. En `infra/`, si la validación de T-02 sale bien, solo las variables opcionales de la cuota y de los límites de reproducción en los compose y los `.env` de ejemplo (aprobado por el usuario el 29-12-2026).
- Las pruebas de la API, Vitest y Playwright en verde, con una e2e nueva (`sonidos.spec.ts`).

## Decisiones del usuario

- Solo los administradores del servidor añaden y borran sonidos.
- Al pulsar un sonido lo oyen todos los del canal de voz.
- Cada persona puede bajar el volumen o apagar los sonidos solo para sí.
- No hay sonidos de serie: el panel empieza vacío.
- Se admite cualquier archivo de audio y se usan sus 5 primeros segundos.
- Los medios de LiveKit no se tocan: ni pistas ni mensajes de datos para esto.

## Decisiones por defecto

Las toma el plan y el usuario puede cambiarlas. Las marcadas con (P) están en «Preguntas abiertas».

| Punto | Decisión | Motivo |
|---|---|---|
| D-01 Quién es administrador | Admin y propietario (`ServerRole.Admin` o superior) | Es la regla del resto de ajustes del servidor |
| D-02 Formato que se sube | El cliente decodifica, recorta, mezcla a mono y sube siempre WAV PCM de 16 bits a 48 kHz (480 KB como máximo) | En PCM el tamaño es la duración: la API la calcula sin decodificar y sin dependencias. De paso se descartan los metadatos del archivo original |
| D-03 Envío | `POST` con JSON y el audio en base64 | `http.ts` solo envía JSON o un `Blob` suelto, y un `Blob` no lleva nombre ni icono. En la query acabarían en la URL |
| D-04 Icono (P) | Un emoji, elegido de una paleta; si no se elige, un icono de altavoz | No añade otra subida ni otra validación de imágenes |
| D-05 Cuota (P) | 24 sonidos por servidor, configurable | Unos 12 MB por servidor como máximo |
| D-06 Límites al reproducir (P) | 5 cada 10 s por usuario y 10 cada 10 s por canal | El primero frena a una persona; el segundo, a varias a la vez |
| D-07 Quién recibe el evento | Solo los participantes del canal que siguen siendo miembros | El resto del servidor no necesita saber qué se pulsa |
| D-08 Ensordecido | No oye los sonidos (se corta el que suena) y no puede pulsarlos | Ensordecer promete silencio; no tiene sentido emitir lo que uno no oye |
| D-09 Silencio propio | Oye y puede pulsar | Silenciarse cierra el micrófono, no la participación |
| D-10 Silencio de moderador | Oye, pero no puede pulsar; lo comprueba la API | Si no, el silencio se esquivaría con sonidos |
| D-11 Sonidos apagados | No se oyen ni se descargan, y la rejilla queda deshabilitada | Igual que ensordecer, pero solo para los sonidos |
| D-12 Volumen inicial | 50 %, con los sonidos encendidos | Un sonido puede llegar a la amplitud máxima |
| D-13 Canales cifrados (P) | Se permiten, con un aviso en el panel | La voz sigue cifrada; lo que se revela es qué sonido se pulsa y cuándo |
| D-14 Registro de moderación | No se anota añadir ni borrar | Cada entrada exige un usuario afectado (`TargetUserId`) y aquí no lo hay. Quién lo subió queda en la fila del sonido |
| D-15 Descarga | Cada sonido se descarga la primera vez que se oye y se guarda en memoria hasta salir | Evita bajar 12 MB al entrar. A cambio, la primera vez suena algo más tarde |
| D-16 Sonidos a la vez | Hasta 4 por cliente; el quinto corta el más antiguo | Permite solapar sin convertirse en ruido |
| D-17 Dónde se gestionan | Solo en el panel de la llamada | Es lo que describe la petición |
| D-18 Cambiar un sonido | No se edita: se borra y se añade otro | El usuario solo habló de añadir y borrar |

## Preguntas abiertas

1. **Canales cifrados (D-13).** ¿Sonidos permitidos con aviso o desactivados? Recomendación: permitidos con aviso.
2. **Icono (D-04).** ¿Basta un emoji o se quiere subir una imagen? Recomendación: emoji. La imagen añade otra subida, otra validación y otra limpieza.
3. **Cuota y límites (D-05 y D-06).** ¿Valen 24 sonidos, 5 pulsaciones cada 10 s por persona y 10 por canal? Recomendación: empezar así; se cambian por configuración.
4. **Quién ha pulsado.** ¿Se muestra el nombre? Recomendación: no en esta entrega. Si se quiere, el evento necesita también `userId`, y conviene decidirlo antes del incremento 2.

## Principios

- La API decide permisos, duración, cuota y límites. Lo que hace el cliente es comodidad.
- Un fallo de los sonidos nunca afecta a la llamada.
- Lo que solo se puede saber en un navegador se prueba antes de construir encima (T-02).
- Sin dependencias nuevas.

## Fuera de alcance

- Sonidos de serie, sonidos personales o compartidos entre servidores.
- Elegir qué 5 segundos se usan, escuchar antes de guardar y normalizar el volumen.
- Renombrar, reordenar, buscar, favoritos y atajos de teclado.
- Mostrar quién ha pulsado (pregunta 4).
- Permisos por rol más finos que Admin y propietario.
- Gestionar los sonidos desde los ajustes del servidor o sin estar en una llamada.
- Cifrar los sonidos de extremo a extremo.

## Referencias

- [AGENTS.md](../../../AGENTS.md) y [plan-arquitectura-y-fases.md](../../../plan-arquitectura-y-fases.md).
- [docs/referencia.md](../../../docs/referencia.md): voz, cifrado, moderación y avatar.
- [infra/PRODUCCION.md](../../../infra/PRODUCCION.md): CSP y cómo se comprueba.
- Reglas de pruebas de la API: [pruebas-api](../../skills/pruebas-api/SKILL.md).
- Planes relacionados: [002-perfil-y-cuenta](../002-perfil-y-cuenta/plan.md) (avatar) y [017-sonidos-de-silenciar](../017-sonidos-de-silenciar/odd.md). En otras ramas: 019 (iconos en los botones), 020 (sonido de ensordecer) y 022 (aviso falso de micrófono).
