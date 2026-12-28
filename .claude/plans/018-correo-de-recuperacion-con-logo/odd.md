# Correo de recuperación con logo: ficha ODD

**Estado:** en revisión (28-12-2026). Implementado y aprobado por `supervisor` en dos revisiones, sin hallazgos en código ni pruebas. Falta que el usuario despliegue y vea el correo en Gmail y Outlook. Worktree y rama `feature/correo-de-recuperacion-con-logo`, desde `162ccaf`.

<!-- tablero: revision -->

Antecedente: [plan 015](../015-recuperacion-de-contrasena-por-correo/specs.md), RF-07.

## Petición

Del 27-12-2026, en orden:

1. «podemos embellecer el correo?», con una captura del correo de recuperación recibido en Gmail.
2. Se le enseñaron dos maquetas, A (clara con cabecera oscura) y B (oscura), y se le explicó que el plan 015 decidió que el correo no llevara imágenes y que muchos clientes las bloquean: «Si quieres el logo, habría que cambiar esa decisión».
3. «sí, implementa la clara con cabecera oscura, con logo».

Del 28-12-2026, al ver el correo real, en el que la dirección para copiar ocupaba cerca de la mitad:

4. A la pregunta «¿Cambio la dirección larga del final por «Si el botón no funciona, abre este enlace»?», con el aviso de que la dirección completa sigue en la versión de texto: «si».

## Resultado

El correo HTML de recuperación tiene cabecera oscura con el logo y «Cotorra», título, botón a todo el ancho, recuadro con la caducidad y el segundo factor, y un pie corto con un segundo enlace por si el botón falla. La dirección completa solo se ve en la versión de texto. Con las imágenes bloqueadas el texto se entiende igual.

## Decisiones

**Del usuario**

- Maqueta A, con logo.
- El correo pasa a llevar una imagen, el logo. Cambia solo ese punto de RF-07 y D-18 del plan 015. Sigue sin nombre visible, dirección, píxeles de seguimiento, fuentes ni estilos externos, y el enlace de recuperación es la única URL en la que se pulsa.
- El pie es «Si el botón no funciona, abre este enlace.», en lugar de la dirección escrita entera que tenía la maqueta (28-12-2026).

**Por defecto**

1. **URL del logo:** `${url.resourcesUrl?keep_before('/idp/')}/images/cotorra-isotipo-128.png`. Motivos y alternativas, abajo.
2. Logo a 40×40 px con esquinas redondeadas. El PNG tiene fondo crema opaco (`web/src/styles.css:358`), así que se ve como una ficha clara sobre la cabecera, igual que en la app.
3. «Elige una contraseña nueva» es un texto nuevo (`cotorraResetTitle`), solo en HTML. La versión de texto no cambia: ya dice «Para elegir una contraseña nueva, abre esta dirección».
4. La duración va sin negrita: sale de `linkExpirationFormatter` dentro de un mensaje, y resaltarla obligaría a partir el texto o a quitar el escapado.
5. Sin código específico para Outlook de Windows: puede ignorar el ancho máximo y las esquinas redondeadas, pero el correo se lee.
6. Se trata como ODD: cambia la presentación de una plantilla en `web/`, no el flujo, el token, su duración ni los permisos.

### De dónde sale la URL del logo

Tiene que ser una imagen por https: Keycloak no permite adjuntarla (CID) y Gmail no muestra `data:`.

| Opción | Resultado |
|---|---|
| **Origen de `url.resourcesUrl` + `/images/…`** | **Elegida** |
| Origen de `link` (`link?keep_before("/idp/")`) | Descartada. Si el enlace no contuviera `/idp/`, `keep_before` devuelve el texto entero y la clave acabaría en la URL de la imagen |
| Recurso del tema (`/idp/resources/<versión>/email/cotorra/…`) | Descartada. La ruta lleva la versión de Keycloak: al actualizar, los correos antiguos podrían perder el logo |

- `url.resourcesUrl` es la dirección pública de Keycloak más `/resources/<versión>/email/<tema>`. No contiene el enlace, la clave ni datos de la persona, así que un fallo dejaría una imagen rota, nunca una fuga.
- Funciona en Keycloak 26.8.2, comprobado en un correo real. Ninguna plantilla de correo del propio Keycloak lo usa: hay que repetir la prueba al actualizarlo.
- El origen lo fija `KC_HOSTNAME`: el dominio de la app en producción (`infra/docker-compose.prod.yml:293`) y `WEB_ORIGIN` en local (`infra/docker-compose.yml:190`).
- **Producción:** Caddy sirve `/images/` con el cliente web, sin sesión y sin pasar por el gateway, con `Cache-Control: no-cache` (`infra/Caddyfile:163-177`). No tiene registro de accesos configurado.
- **Local:** Vite la sirve desde `web/public/` en el mismo origen que `/idp` (`web/vite.config.ts:13-20`). Solo se ve con Vite levantado y en el mismo equipo.
- La URL es igual para todos: no identifica a quién abre el correo.
- El archivo no debe renombrarse ni borrarse: los correos ya enviados lo piden, y Caddy devolvería `index.html` en su lugar.

## Diseño

Tablas con `role="presentation"` y estilos en línea, Arial/Helvetica. De arriba abajo:

| Zona | Estilo |
|---|---|
| Página | Fondo `#f2f3f5`, relleno 32px 12px, tabla centrada de 520px de ancho máximo |
| Cabecera | Fondo `#111114`, relleno 22px 32px, esquinas superiores 16px. Logo y, a 12px, «Cotorra» en texto: 24px, negrita, `#f4f4f6` |
| Cuerpo | Fondo blanco, relleno 32px 32px 28px |
| Título (`h1`) | `cotorraResetTitle`, 28px, interlineado 1.2, `#111114` |
| Introducción | `cotorraResetIntro`, 16px, interlineado 1.5, `#3d434b` |
| Botón | Celda a todo el ancho, `#c6f36b`, esquinas 10px. Dentro, enlace `display:block`, relleno 16px 20px, 16px, negrita, `#111114`, sin subrayar |
| Recuadro | Fondo `#f5f7f0`, borde izquierdo 4px `#c6f36b`, esquinas 8px, relleno 16px 18px, 14px. Dos párrafos: `cotorraResetExpiry` y `cotorraResetSecondFactor` |
| Aviso | `cotorraResetIgnore`, 14px, `#3d434b` |
| Pie | Línea superior `#e6e8eb`, esquinas inferiores 16px, 12px, `#57606a`. `cotorraResetFallback` y, como enlace subrayado en `#111114`, `cotorraResetFallbackLink`. Sin la dirección escrita |

El logo es `<img>` con `alt=""` (el nombre ya está en texto), `width="40"`, `height="40"` y `display:block`.

## Archivos afectados

Las líneas son las de después del cambio.

- `web/idp-theme/src/email/html/password-reset.ftl:1-40`: diseño nuevo; el logo en la 16, el botón en la 25 y el pie en la 35.
- `web/idp-theme/src/email/messages/messages_es.properties:3-7`: se añade `cotorraResetTitle`, y `cotorraResetFallback` y `cotorraResetFallbackLink` sustituyen a `cotorraResetCopy`.
- Pruebas: `web/idp-theme/src/emailTheme.test.ts` y `web/e2e/recuperacion.spec.ts:52-80`.
- Plan 015: una nota en RF-07 (`specs.md`) y en D-18 (`intent.md`) que remite aquí.

Sin cambios en la versión de texto, el PNG, `api/` ni `infra/`. Sin dependencias nuevas.

## Fuera de alcance

- Los demás correos de Keycloak, el asunto y el remitente.
- Un logo nuevo o con fondo transparente.
- Versión para modo oscuro.
- Reescribir el plan 015.

## Criterios de aceptación

- [x] El HTML sigue la sección Diseño, y la versión de texto no cambia.
- [x] Vitest: el HTML tiene **exactamente un** `<img>`, con el `src` decidido comparado literalmente, `alt=""`, `width="40"` y `height="40"`, y ningún otro `src=`, `srcset`, `background=` ni URL.
- [x] Vitest: en el HTML, la única expresión nueva es la del logo, y `link` aparece exactamente dos veces, las dos como `href` de un `<a>` (botón y pie), nunca como texto visible. La versión de texto conserva la dirección y no admite imágenes.
- [x] Vitest: se mantiene la prohibición de `no_esc`, de datos del usuario, de hojas de estilo y de fuentes externas.
- [x] E2e, sobre el correo real: el `src` es exactamente `<origen>/images/cotorra-isotipo-128.png`, sin nada del enlace ni de la persona.
- [x] E2e: las únicas URL del HTML son el enlace y el logo; los dos `href` son el enlace, que no se ve escrito, y la versión de texto solo lleva el enlace.
- [x] E2e: pedir el logo sin cookies responde 200 con `image/png`.
- [x] Capturas del correo real a 1280 y 375 px, con imágenes: sin desplazamiento horizontal y «Cotorra» legible.
- [ ] Lo mismo con las imágenes bloqueadas. Comprobado solo en la primera versión, antes de cambiar el pie: el texto se lee, pero Chromium pinta un icono pequeño de imagen rota junto a «Cotorra».
- [ ] El usuario ve bien el correo en Gmail y Outlook, con las imágenes bloqueadas y permitidas.

## Verificación

| Comprobación | Resultado |
|---|---|
| `npm ci` | 0 vulnerabilidades |
| `npm test` | 796 de 796 (`implementador` y `supervisor`, también tras el cambio del pie) |
| `npm run lint` | Sin errores (ambos) |
| `npm run build` | Correcto (`implementador` tras cada cambio; `supervisor`, solo en la primera revisión) |
| Imagen de Keycloak con el tema | Construida al levantar la pila aislada |
| `e2e/recuperacion.spec.ts` completa | 7 de 7, una vez con cada versión del pie, en la pila aislada `cotorra-correo018` (`implementador`). El `supervisor` revisó el registro, no la repitió |
| URL real del logo en el correo | `http://localhost:15173/images/cotorra-isotipo-128.png` |
| Capturas en Chromium sin ventana, a 1280 y 375 px | Primera versión, con y sin imágenes; versión final, solo con imágenes |
| `node .githooks/scan-leaks.mjs --all` | Sin hallazgos (ambos, y al cerrar la ficha) |

**Mutaciones** (cada una hizo fallar las pruebas; todas restauradas):

| Cambio introducido | Pruebas que fallan |
|---|---|
| `src` sacado de `link` | 2 |
| Segunda imagen | 2 |
| `<#assign x = link>` | 2 |
| Atributo `background` | 1 |
| `${link}` en la cabecera | 1 |
| `alt` con texto | 1 |
| `${link}` como texto del pie | 1 |
| `${link}` como texto del enlace del pie | 1 |

La pila aislada y sus imágenes están borradas.

**Sin comprobar:** Gmail y Outlook reales, el logo servido por Caddy en producción y el despliegue.

**Queda para el usuario, tras desplegar**

- El despliegue recrea Keycloak y corta la entrada un momento. No hay que volver a activar la recuperación si ya lo estaba: el realm usa este mismo tema.
- Pedir un correo de recuperación y verlo en Gmail y Outlook, con las imágenes bloqueadas y permitidas. El logo debe cargar desde el dominio de la app.
- Si se ve bien, la ficha pasa a `hecho`.
