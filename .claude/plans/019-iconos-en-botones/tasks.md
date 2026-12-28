# Iconos en los botones: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: completado (15 de 15) el 28-12-2026, con una excepción: `voz.spec.ts:261` falla, es un fallo previo al sprint (ver T-12) y queda como tarea aparte.

<!-- tablero: hecho -->

Una casilla se marca solo cuando su «Hecho cuando» está comprobado. Rutas relativas a `web/`, salvo que se indique otra cosa. Verificación común: `npm run build`, `npm run lint` y `npm test`, desde `web/`. Los commits los ejecuta el usuario, en Conventional Commits y sin atribución a IA.

«Comprobación de icono» significa, para cada botón: nombre accesible y `title` esperados, un `svg` dentro y `textContent` vacío.

## 1. Canales, mensajes y transmisiones

- [x] **T-01** Instalar las dependencias y comprobar el punto de partida.
  - Requisitos: RNF-05.
  - Archivos: ninguno. `node_modules` no se versiona.
  - Dependencias: ninguna.
  - Pruebas unitarias: las que ya existen, sin cambios.
  - Pruebas e2e: no aplica, todavía no hay cambios.
  - Hecho cuando: `npm ci` termina en `web/`, la verificación común pasa y `package-lock.json` no cambia.
- [x] **T-02** Iconos del incremento 1 y clases `icon-only` e `icon-danger`.
  - Requisitos: RF-09, RNF-03, RNF-04, RNF-05.
  - Archivos: `src/components/icons.tsx`, `src/components/icons.test.tsx` (nuevo), `src/styles.css` (sección 2, tras `:160`).
  - Dependencias: T-01.
  - Pruebas unitarias: cada icono nuevo lleva `aria-hidden="true"`, no contiene `<title>` y aplica `size`.
  - Pruebas e2e: no aplica, los iconos aún no se usan.
  - Hecho cuando: existen `PencilIcon`, `TrashIcon`, `SpeakerOffIcon`, `FullscreenIcon` y `FullscreenExitIcon`, y la regla `button.icon` no ha cambiado.
- [x] **T-03** Editar y borrar en canales, sin tapar el contador.
  - Requisitos: RF-01, RF-05, RNF-01, RNF-02, RNF-03, RNF-04.
  - Archivos: `src/pages/ServerView.tsx:71-72`, `src/pages/ServerView.test.tsx`, `src/styles.css` (`:424-431`, `:842-843` y `:866-867`).
  - Dependencias: T-02.
  - Pruebas unitarias: comprobación de icono en un canal de texto y en uno de voz; cada botón abre su diálogo; un Member no tiene los botones.
  - Pruebas e2e: la medida del contador se hace en T-06, porque jsdom no calcula posiciones.
  - Hecho cuando: cumple RF-01, la reserva de sitio está corregida en los tres puntos de la hoja de estilos y el fundido solo actúa al aparecer.
- [x] **T-04** Editar y borrar en mensajes.
  - Requisitos: RF-02, RNF-01, RNF-02, RNF-03, RNF-04.
  - Archivos: `src/chat/MessageItem.tsx:136-137`, `src/chat/MessageItem.test.tsx`.
  - Dependencias: T-02.
  - Pruebas unitarias: comprobación de icono en un mensaje propio; un moderador solo ve la papelera en uno ajeno; sin permiso no hay botones.
  - Pruebas e2e: `e2e/chat.spec.ts:73-113` ya cubre editar, borrar y llegar con el teclado; se ejecuta en T-06.
  - Hecho cuando: cumple RF-02 y el editor conserva «Cancelar» y «Guardar».
- [x] **T-05** Visor y lista de transmisiones.
  - Requisitos: RF-03, RF-04, RNF-01, RNF-02, RNF-03, RNF-04.
  - Archivos: `src/voice/StreamStage.tsx:48-50` y `:106-113`, `src/voice/StreamStage.test.tsx`, `src/styles.css` (`:714` y `:718`).
  - Dependencias: T-02.
  - Pruebas unitarias: comprobación de icono en los tres estados de la lista, incluida la vista previa propia, y en los botones del visor; escuchar y silenciar cambian de nombre e icono; pantalla completa inactiva y activa, con su `title` y su `aria-pressed`; «Ver todas» y «Dejar de ver todas» conservan el texto.
  - Pruebas e2e: `e2e/pantalla.spec.ts` ya cubre los cuatro botones, incluido que no se recorten entre 360 y 1280 px; se ejecuta en T-06.
  - Hecho cuando: cumple RF-03 y RF-04 y `.stage-actions button` no ha cambiado.
- [x] **T-06** E2e del incremento 1.
  - Requisitos: RF-01 a RF-05, RNF-01, RNF-02, RNF-03.
  - Archivos: `e2e/canales.spec.ts`.
  - Dependencias: T-03, T-04, T-05.
  - Pruebas unitarias: no aplica, son pruebas de extremo a extremo.
  - Pruebas e2e: el escenario nuevo «los botones de fila no tapan el contador» de [plan.md](plan.md), más `canales`, `chat`, `pantalla` y `capturas` completas.
  - Hecho cuando: el escenario nuevo falla con el código de partida a 900 px y pasa con el nuevo, y las demás pasan sin cambiar sus selectores. Si no se pueden ejecutar, se dice y la tarea queda sin marcar.
  - Nota: e2e ejecutadas por el usuario el 28-12-2026 contra su API local: `canales` (3, incluida «los botones de fila no tapan el contador») y `capturas` (1) pasan; `chat` y `pantalla` pasan.
- [x] **T-07** Revisión de `supervisor` del incremento 1.
  - Requisitos: RF-01 a RF-05, RF-09 (iconos del incremento 1), RNF-01 a RNF-05.
  - Archivos: ninguno.
  - Dependencias: T-06.
  - Pruebas unitarias: ejecuta la verificación común.
  - Pruebas e2e: comprueba el resultado de T-06.
  - Hecho cuando: hay aprobación, con dos vueltas como máximo.
  - Nota: la aprobación es de `supervisor` (28-12-2026). El resultado de las e2e no lo comprobó `supervisor`: lo comprobó después la sesión principal con la salida que pegó el usuario.

## 2. Moderación y avisos

- [x] **T-08** Iconos del incremento 2.
  - Requisitos: RF-09.
  - Archivos: `src/components/icons.tsx`, `src/components/icons.test.tsx`.
  - Dependencias: T-07.
  - Pruebas unitarias: las mismas de T-02, con los cuatro iconos nuevos.
  - Pruebas e2e: no aplica, los iconos aún no se usan.
  - Hecho cuando: existen `MicOffIcon`, `ScreenOffIcon`, `UserMinusIcon` y `BanIcon`.
- [x] **T-09** Acciones sobre los participantes de voz.
  - Requisitos: RF-06, RNF-01, RNF-02, RNF-03, RNF-04.
  - Archivos: `src/voice/VoiceParticipants.tsx:100-123`, `src/voice/VoiceParticipants.test.tsx`, `src/styles.css` (quitar `:692`).
  - Dependencias: T-08.
  - Pruebas unitarias: comprobación de icono en los cuatro botones y en «Quitar silencio de servidor a …»; con una acción en curso, los de moderación están deshabilitados y conservan icono y `title`, y «Ver» sigue habilitado; tras un error se vuelven a habilitar y se ve el aviso.
  - Pruebas e2e: `e2e/moderacion.spec.ts` ya cubre las cuatro acciones; se ejecuta en T-12.
  - Hecho cuando: cumple RF-06 y los iconos de estado no han cambiado.
- [x] **T-10** Expulsar y vetar en el cajón de miembros.
  - Requisitos: RF-07, RNF-01, RNF-02, RNF-03, RNF-04.
  - Archivos: `src/pages/MembersDrawer.tsx:26-27`, `src/pages/MembersDrawer.test.tsx`, `src/styles.css` (quitar `:738`).
  - Dependencias: T-08, T-09.
  - Pruebas unitarias: comprobación de icono en los dos botones; cada uno pide su acción (`kick` o `ban`).
  - Pruebas e2e: `e2e/moderacion.spec.ts:134-136` y `:166-174` ya cubren vetar y quién ve los botones; se ejecuta en T-12.
  - Hecho cuando: cumple RF-07 y `src/pages/SettingsPage.tsx` no ha cambiado.
- [x] **T-11** Cerrar el aviso global.
  - Requisitos: RF-08, RNF-01, RNF-02, RNF-03.
  - Archivos: `src/pages/AppLayout.tsx:148`, `src/pages/AppLayout.test.tsx`.
  - Dependencias: T-08.
  - Pruebas unitarias: con un `ServerDeleted` aparece el aviso, su botón pasa la comprobación de icono y al pulsarlo desaparece.
  - Pruebas e2e: se añade en T-12.
  - Hecho cuando: cumple RF-08 y `src/desktop/UpdateNotice.tsx` no ha cambiado.
- [x] **T-12** E2e del incremento 2.
  - Requisitos: RF-06, RF-07, RF-08, RNF-01.
  - Archivos: `e2e/moderacion.spec.ts`.
  - Dependencias: T-09, T-10, T-11.
  - Pruebas unitarias: no aplica, son pruebas de extremo a extremo.
  - Pruebas e2e: en la prueba del veto, el afectado cierra el aviso con «Cerrar aviso». Se ejecutan `moderacion`, `miembros`, `pantalla`, `e2ee`, `voz` y `chat` completas, con LiveKit.
  - Hecho cuando: todas pasan sin cambiar los selectores que ya había. Si no se pueden ejecutar, se dice y la tarea queda sin marcar.
  - Nota: con una excepción. En la ejecución del usuario del 28-12-2026 (API local con LiveKit), `chat`, `pantalla`, `moderacion`, `miembros`, `e2ee` y `voz` dan 57 pruebas pasadas y 1 fallada: `voz.spec.ts:261`, «el indicador de quién habla marca al que emite audio (micrófono falso)». No la causa este sprint: falla 3 de 3 en la carpeta principal, sin estos cambios (mismos archivos de voz que `fc55587`, mismas versiones de `livekit-client` y Playwright), y 5 de 5 en este worktree. Causa desconocida; el plan 010 ya la anotaba como intermitente. Queda como tarea aparte.
- [x] **T-13** Documentación.
  - Requisitos: RF-03, RF-06, RF-07.
  - Archivos: `docs/referencia.md` (raíz del repositorio), líneas 141, 142 y 145.
  - Dependencias: T-09, T-10.
  - Pruebas unitarias: no aplica, es documentación.
  - Pruebas e2e: no aplica, es documentación.
  - Hecho cuando: el texto dice que esos botones son iconos con ayuda al pasar el ratón, y conserva los nombres de las acciones.
- [x] **T-14** Revisión de `supervisor` del incremento 2.
  - Requisitos: RF-06 a RF-09, RNF-01 a RNF-05.
  - Archivos: ninguno.
  - Dependencias: T-12, T-13.
  - Pruebas unitarias: ejecuta la verificación común.
  - Pruebas e2e: comprueba el resultado de T-12.
  - Hecho cuando: hay aprobación, con dos vueltas como máximo; no hay cambios en `api/`, `infra/`, `desktop/` ni en las dependencias, y `node .githooks/scan-leaks.mjs --all` no encuentra nada.
  - Nota: la aprobación es de `supervisor` (28-12-2026). El resultado de las e2e no lo comprobó `supervisor`: lo comprobó después la sesión principal con la salida que pegó el usuario.
- [x] **T-15** Comprobación manual (la hace el usuario).
  - Requisitos: RF-01 a RF-08, RNF-02, RNF-04.
  - Archivos: ninguno.
  - Dependencias: T-14.
  - Pruebas unitarias: no aplica.
  - Pruebas e2e: no aplica; si un icono se entiende y cómo se ve se valora a mano.
  - Hecho cuando: el usuario confirma los cuatro puntos de la verificación manual de [plan.md](plan.md).
  - Nota: el usuario confirmó la comprobación manual el 28-12-2026: «los iconos están bien, cierra T-15». No detalló los cuatro puntos por separado.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 | T-03, T-06, T-07, T-15 |
| RF-02 | T-04, T-06, T-07, T-15 |
| RF-03 | T-05, T-06, T-07, T-13, T-15 |
| RF-04 | T-05, T-06, T-07, T-15 |
| RF-05 | T-03, T-06, T-07, T-15 |
| RF-06 | T-09, T-12, T-13, T-14, T-15 |
| RF-07 | T-10, T-12, T-13, T-14, T-15 |
| RF-08 | T-11, T-12, T-14, T-15 |
| RF-09 | T-02, T-07, T-08, T-14 |
| RNF-01 | T-03 a T-07, T-09 a T-12, T-14 |
| RNF-02 | T-03 a T-07, T-09 a T-11, T-14, T-15 |
| RNF-03 | T-02 a T-07, T-09 a T-11, T-14 |
| RNF-04 | T-02 a T-05, T-07, T-09, T-10, T-14, T-15 |
| RNF-05 | T-01, T-02, T-07, T-14 |
