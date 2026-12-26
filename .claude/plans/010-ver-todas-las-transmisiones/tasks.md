# Ver todas las transmisiones: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: hecho (8 de 8), en el commit `5bd6e66` sobre `8a7514c` (24-12-2026). Una casilla se marca solo cuando su «Hecho cuando» está comprobado. Rutas relativas a `web/`, salvo que se indique otra cosa. Verificación común: `npm run build`, `npm run lint` y `npm test`. Los commits los ejecuta el usuario, en Conventional Commits y sin atribución a IA.

## 1. Ver varias transmisiones a la vez

- [x] **T-01** Controlador: `watching` como lista, `listening` y sus cinco operaciones.
  - Requisitos: RF-01, RF-02, RF-03, RF-06, RF-07, RF-08, RF-09, RNF-02.
  - Archivos: `src/voice/controller.ts`, `controller.test.ts`, `controller.e2ee.test.ts` si hace falta.
  - Dependencias: ninguna.
  - Pruebas unitarias: añadir sin quitar, ver todas con la propia, dejar una, dejar todas, fin de una sin resuscribir las demás, transmisión nueva que no se abre sola, misma referencia sin cambios, un solo audio (elegir, cambiar, silenciar, sin relevo, pista tardía), `pendingWatch`, ensordecer, limpieza, y «Ver todas» en un canal cifrado sin suscribir pistas sin cifrar.
  - Pruebas e2e: se cubren en T-04.
  - Hecho cuando: las pruebas pasan y las anteriores del controlador siguen verdes.
- [x] **T-02** Exponer las operaciones en el contexto de voz.
  - Requisitos: RF-01, RF-02, RF-03.
  - Archivos: `src/voice/VoiceContext.tsx`, `VoicePanel.test.tsx`.
  - Dependencias: T-01.
  - Pruebas unitarias: las existentes, con el tipo nuevo de `watching`.
  - Pruebas e2e: «Ver» desde el listado, ya cubierto en `e2e/pantalla.spec.ts`.
  - Hecho cuando: «Ver» del listado añade la transmisión, y `npm run build` pasa.
- [x] **T-03** Vista con un visor por transmisión y cuadrícula adaptable.
  - Requisitos: RF-02, RF-03, RF-04, RF-05, RNF-01, RNF-02.
  - Archivos: `src/voice/StreamStage.tsx`, `StreamStage.test.tsx` (nuevo), `src/styles.css`.
  - Dependencias: T-02.
  - Pruebas unitarias: un visor por transmisión, «Dejar de ver» solo de la elegida, «Ver todas» visible, oculto y deshabilitado, «Dejar de ver todas», «Escuchar»/«Silenciar» y su marca, nombres accesibles distintos, y salida de pantalla completa solo del visor que la tenía.
  - Pruebas e2e: se cubren en T-04.
  - Hecho cuando: cumple RF-04 y RF-05, y con una sola transmisión el aspecto no cambia.
- [x] **T-04** E2e con dos emisores y un espectador.
  - Requisitos: RF-02, RF-05, RF-07, RNF-04.
  - Archivos: `e2e/pantalla.spec.ts`.
  - Dependencias: T-03.
  - Pruebas unitarias: no aplica, es una prueba de extremo a extremo.
  - Pruebas e2e: el escenario nuevo de [plan.md](plan.md), con sus comprobaciones de audio, más `pantalla.spec.ts`, `e2ee.spec.ts` y `moderacion.spec.ts` completas.
  - Hecho cuando: todas pasan contra la pila local. Si no se pueden ejecutar, se dice y la tarea queda sin marcar.
  - Estado: las e2e `pantalla` (17), `e2ee` y `moderacion` (15 entre ambas) y `voz` (14) pasaron con LiveKit real en un entorno local aislado.
- [x] **T-05** Documentación.
  - Requisitos: RNF-04.
  - Archivos: `docs/referencia.md` («Pantalla compartida»: suscripción manual, convivencia con el chat y listado de canales).
  - Dependencias: T-03.
  - Pruebas unitarias: no aplica.
  - Pruebas e2e: no aplica.
  - Hecho cuando: el texto describe el comportamiento entregado y no dice que se ve una sola transmisión.
- [x] **T-06** Revisión de `supervisor`.
  - Requisitos: todos.
  - Archivos: ninguno.
  - Dependencias: T-04, T-05.
  - Pruebas unitarias: ejecuta la verificación común.
  - Pruebas e2e: comprueba el resultado de T-04.
  - Hecho cuando: hay aprobación, con dos vueltas como máximo; no hay cambios en `api/`, `infra/`, `desktop/` ni en las dependencias, y `node .githooks/scan-leaks.mjs --all` no encuentra nada.
  - Estado: aprobada por `supervisor`. Hubo más de dos vueltas en total porque el usuario amplió el alcance (audio de una sola, vista previa inmediata y corregir «Silenciar»).
- [x] **T-07** Comprobación manual (la hace el usuario).
  - Requisitos: RF-01 a RF-08, RNF-01.
  - Archivos: ninguno.
  - Dependencias: T-06.
  - Pruebas unitarias: no aplica.
  - Pruebas e2e: no aplica; el audio real, la fluidez y el aspecto se valoran a mano.
  - Hecho cuando: el usuario confirma los seis puntos de la verificación manual de [plan.md](plan.md).
  - Estado: el usuario confirmó que la vista funciona con dos transmisiones y que probó el audio, y pidió marcarla. No informó por separado de los puntos 2, 4, 5 y 6 de la verificación manual (pantalla completa, aspecto con una sola, canal cifrado y fluidez).

## 2. Vista previa inmediata

- [x] **T-08** Mostrar todas las transmisiones al abrir la vista.
  - Requisitos: RF-07, RF-10.
  - Archivos: `src/voice/controller.ts`, `VoiceContext.tsx`, sus pruebas, `e2e/pantalla.spec.ts`, `docs/referencia.md`.
  - Dependencias: T-01 a T-03.
  - Pruebas unitarias: un caso por criterio de RF-10, incluida la no suscripción de pistas sin cifrar.
  - Pruebas e2e: el escenario de vista previa inmediata de [plan.md](plan.md).
  - Hecho cuando: pasan las unitarias y las e2e de pantalla, cifrado y moderación.

## Fuera del plan

- Corregido en el mismo commit: «Silenciar» o «Ensordecer» pulsado mientras se abría el micrófono podía no aplicarse y mostrar silencio con el micrófono emitiendo; ya ocurría antes de este sprint.
- Pendiente: la e2e de `voz.spec.ts` «el indicador de quién habla…» falla de forma intermitente en repeticiones simultáneas (3 de 15 la última vez; ya ocurría antes del sprint) y su causa no se conoce.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 Mirar varias a la vez | T-01, T-02, T-06, T-07 |
| RF-02 «Ver todas» | T-01, T-02, T-03, T-04, T-06, T-07 |
| RF-03 Dejar de ver | T-01, T-02, T-03, T-06, T-07 |
| RF-04 Visores | T-03, T-06, T-07 |
| RF-05 Cuadrícula adaptable | T-03, T-04, T-06, T-07 |
| RF-06 Suscripción | T-01, T-06, T-07 |
| RF-07 Empiezan o terminan | T-01, T-04, T-06, T-07 |
| RF-08 Canales cifrados | T-01, T-06, T-07 |
| RF-09 Limpieza | T-01, T-06 |
| RF-10 Vista previa inmediata | T-08 |
| RNF-01 Accesibilidad | T-03, T-06, T-07 |
| RNF-02 Estabilidad de la interfaz | T-01, T-03, T-06 |
| RNF-03 Alcance técnico | T-06 |
| RNF-04 Pruebas y documentación | T-04, T-05, T-06 |
