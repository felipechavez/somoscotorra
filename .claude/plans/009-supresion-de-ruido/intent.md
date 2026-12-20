# Supresión de ruido: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Esta documentación guía una implementación posterior; escribirla no implementa nada.

Petición original del usuario:

> «me gustaria indagar en la supresion de ruidos. usuarios lo recomiendan por que se escucha todo»

## Problema

- La sala se crea sin opciones de captura (`web/src/voice/controller.ts:133-134`): solo actúa la supresión del navegador, que LiveKit pide por defecto.
- Esa supresión deja pasar teclado, ventiladores, golpes y voces de fondo.
- El usuario no puede ajustar nada ni ver qué nivel capta su micrófono.

## Objetivo

Que los demás oigan la voz y no el entorno. El micrófono se procesa en el navegador con RNNoise y una puerta de ruido ajustable antes de codificarse, cifrarse y publicarse.

## Resultado esperado

- Supresión activa por defecto, con interruptor en el panel de voz y en Configuración > Voz y audio.
- Sensibilidad ajustable con medidor de nivel.
- Si el navegador no puede usarla, la llamada sigue con la supresión del navegador y se avisa.
- Funciona con cambio de micrófono, silencio, push-to-talk, canales cifrados y la app de escritorio.

## Decisiones del usuario

1. **RNNoise (WebAssembly) con una puerta de ruido** de sensibilidad ajustable encima.
2. **Activa por defecto**, con interruptor en el panel de voz y en Configuración > Voz y audio.
3. **La preferencia se guarda en `localStorage`**, como los dispositivos.
4. Elegir RNNoise implica añadir `'wasm-unsafe-eval'` a `script-src`.

## Decisiones por defecto

Propuestas por el plan; se cambian si no encajan.

- **Dependencia:** `@sapphi-red/web-noise-suppressor`, versión exacta 0.4.2. La comparación está en [plan.md](plan.md).
- **Puerta propia:** la de la librería corta de golpe, no cambia el umbral en marcha y no informa del nivel.
- **Un solo interruptor** para RNNoise y la puerta. Apagado, queda la supresión del navegador.
- **Supresión nativa:** con RNNoise activo se apagan `noiseSuppression` y `voiceIsolation`. La cancelación de eco y la ganancia automática siguen activas.
- **Puerta:** umbral de −50 dB (rango de −80 a −20), histéresis de 6 dB, retención de 200 ms, apertura de 5 ms y cierre de 150 ms. En −80 queda siempre abierta.
- **Panel:** el interruptor va en «Dispositivos de audio»; la sensibilidad y el medidor, solo en Configuración.
- **«Probar micrófono»** en Configuración permite ajustar sin llamada. No publica ni reproduce nada.
- **CPU:** como máximo 5 puntos porcentuales de un núcleo en el equipo del usuario.
- **Licencias:** se anotan en `docs/referencia.md`.

## Principios

- La llamada va primero: un fallo de la supresión nunca deja al usuario mudo, desconectado ni en «solo escuchando».
- Silenciar es inmediato y no espera a la supresión.
- El audio se procesa en el equipo del usuario; no se registra ni se envía a otro sitio.
- Una sola dependencia nueva, sin CDN.

## Fuera de alcance

- Filtrar el audio que se recibe de otros.
- Filtrar el audio de la pantalla compartida.
- Krisp: exige LiveKit Cloud y aquí LiveKit es propio.
- Otros modelos de la librería (Speex, GTCRN).
- Controles para la cancelación de eco o la ganancia automática.
- Sincronizar la preferencia entre equipos. Cambios en `api/` o en el código de `desktop/`.

## Referencias

- `AGENTS.md`, `plan-arquitectura-y-fases.md` (Fase 3) y `docs/referencia.md` («Voz»).
- `infra/PRODUCCION.md` («Content-Security-Policy y Permissions-Policy»).
- Estilo: `.claude/plans/002-perfil-y-cuenta/`.
