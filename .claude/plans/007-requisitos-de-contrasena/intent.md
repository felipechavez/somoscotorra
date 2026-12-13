# Requisitos de contraseña: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Esta documentación (intención, requisitos, diseño técnico y tareas) guía el sprint de requisitos de contraseña. Escribir estos cuatro documentos no implementa nada. La carpeta se llama `007-requisitos-de-contrasena` (correlativo siguiente a `006-rebranding-cotorra`) y va en ASCII. El cambio **está en curso**: un agente `implementador` trabaja en él mientras se escribe este plan, así que ninguna tarea figura como hecha y las líneas citadas son las del commit `1caeca3` (rama `feature/strict-password-policy`), que pueden moverse durante la implementación.

Peticiones originales del usuario, en orden:

> «necesito agregar algo como esto, y que el usuario pueda repetir la contraseña en el formulario de registro.»

Con una imagen adjunta: campo de contraseña con botón de ojo, barra de fortaleza de 4 segmentos con la etiqueta «Weak» y la lista «At least 8 characters; One uppercase letter (A-Z); One lowercase letter (a-z); One number (0-9); One symbol (!, @, #, $...)», con un check verde en los requisitos cumplidos.

> «haz un sprint nuevo»

Preguntado por el contenido del sprint, eligió: este cambio, con plan SDD.

## Problema

- La política de contraseñas de la API solo exige longitud: `RequiredLength = 10` y las cuatro reglas de composición desactivadas (`api/src/SomosCotorra.Api/Program.cs:150-154`).
- El formulario de registro pide la contraseña una sola vez, sin forma de verla ni de saber qué le falta: solo una pista «Mínimo 10 caracteres.» (`web/src/pages/AuthPages.tsx:102`).
- El cambio de contraseña de la configuración de usuario tiene la misma pista y no muestra requisitos ni fortaleza (`web/src/account/AccountSection.tsx:200`).
- El usuario solo descubre que su contraseña no vale cuando la API responde 400 con un mensaje que habla únicamente de la longitud (`api/src/SomosCotorra.Api/Auth/AuthEndpoints.cs:81` y `api/src/SomosCotorra.Api/Account/AccountEndpoints.cs:120`).

## Objetivo

Una política de contraseñas nuevas más estricta, idéntica en la web y en la API, y un campo de contraseña que la explique mientras se escribe: botón de ojo para mostrarla, barra de fortaleza de cuatro segmentos con etiqueta y lista de requisitos con marca de cumplido. El registro añade un campo para repetir la contraseña.

## Resultado esperado

- La API rechaza en el registro y en el cambio de contraseña las contraseñas nuevas que no cumplan la política, con un mensaje que enumera los requisitos.
- `web/` tiene un componente reutilizable y accesible de contraseña nueva que se usa en el registro y en el cambio de contraseña, y el registro tiene «Repite la contraseña».
- El cliente no envía la petición si la contraseña no cumple la política o si la repetición no coincide.
- Las suites de .NET, Vitest y Playwright en verde con las contraseñas de prueba adaptadas a la política, y la documentación que cita la política actualizada.

## Decisiones del usuario

1. **Política:** mínimo **10** caracteres (no 8, como en la imagen) y las cuatro reglas de composición: una mayúscula (A-Z), una minúscula (a-z), un número (0-9) y un símbolo. Se exigen en la web **y** en la API.
2. **Máximo de 128 caracteres** sin cambios.
3. **El login y el borrado de cuenta no aplican la política**: las cuentas existentes con contraseñas que no la cumplen siguen entrando y pueden borrar su cuenta.
4. **Alcance:** el formulario de registro y el cambio de contraseña de la configuración de usuario. Ambos llevan ojo, barra y lista.
5. **El registro añade «Repite la contraseña».**
6. **Interfaz en español** (la imagen está en inglés).

## Decisiones por defecto

Propuestas por el plan; se cambian si no encajan. Varias coinciden con las indicaciones que ya recibió el `implementador`.

- **Reglas del cliente iguales a las de ASP.NET Identity:** mayúscula = `A-Z`, minúscula = `a-z`, número = `0-9` (solo ASCII) y símbolo = **cualquier otro carácter** (la ñ, las vocales con tilde y el espacio cuentan como símbolo). La longitud se mide con `.length` de JavaScript (unidades UTF-16), como `string.Length` en .NET.
- **Fortaleza:** cuatro niveles derivados de cuántos requisitos se cumplen, con etiquetas «Débil», «Media», «Buena» y «Fuerte». «Fuerte» **solo** con los cinco requisitos; con el campo vacío la barra está apagada y sin etiqueta visible. No se usa ninguna librería de estimación (zxcvbn u otra).
- **Textos de la lista:** «Al menos 10 caracteres», «Una letra mayúscula (A-Z)», «Una letra minúscula (a-z)», «Un número (0-9)» y «Un símbolo (!, @, #, $...)».
- **Mensaje de error de la política** (mismo texto en la API y en el cliente): «La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).». La API devuelve un único mensaje en el campo (`password` o `newPassword`), no uno por regla.
- **Mensaje de no coincidencia:** «Las contraseñas no coinciden.» (el que ya usa el cambio de contraseña, `AccountSection.tsx:177`).
- **El botón de enviar no se desactiva:** al enviar, si la contraseña no cumple o la repetición no coincide, se muestran los errores en los campos y no se hace ninguna petición. La lista y la barra se actualizan mientras se escribe; los errores de campo, solo al enviar.
- **El ojo solo va en el campo de contraseña nueva** («Contraseña» en el registro y «Contraseña nueva» en la configuración). «Repite la contraseña», «Repite la contraseña nueva», «Contraseña actual» y el login quedan como campos de contraseña simples.
- **Botón del ojo:** `type="button"`, nombre accesible fijo «Mostrar contraseña» con `aria-pressed` (patrón de botón conmutador) y `title` que alterna entre «Mostrar contraseña» y «Ocultar contraseña».
- **Sin e2e nuevas:** las e2e existentes que registran o cambian la contraseña se adaptan; los casos negativos del formulario se cubren con Vitest.
- **Documentación:** se actualiza `README.md` (sección de cuenta) con la política. `AGENTS.md` no cambia (no cita la política). `plan-arquitectura-y-fases.md` ya tiene la línea del sprint (la escribió la sesión principal).
- La contraseña del canal e2ee (`web/src/voice/PasswordDialog.tsx`, mínimo 10 caracteres solo en el cliente) **no** se toca: es otra contraseña y otra política.

## Principios

- Una sola fuente de verdad en cada lado: Identity en la API (`Program.cs`) y un módulo de política en la web que replica sus reglas exactamente. Si una cambia, la otra también.
- La validación del cliente es una ayuda; la autoridad es la API.
- Sin dependencias nuevas (NuGet ni npm). Iconos con el `Glyph` propio de `web/src/components/icons.tsx`. Estilos por clases y atributos `data-*` en `styles.css` (la CSP tiene `style-src 'self'`, `infra/Caddyfile:75`).
- Accesibilidad: label asociado, requisitos y fortaleza enlazados con `aria-describedby`, estado de cada requisito anunciado en texto (no solo por color o icono).
- Conservar el contrato de pruebas e2e en lo posible; los selectores que cambian se ajustan con `exact` donde el ojo o la lista vuelvan ambigua una etiqueta.
- Privacidad: las contraseñas no se registran en logs ni se envían a ningún sitio salvo a la API. Datos ficticios en pruebas y documentación (`usuario@example.com`); sin contraseñas literales realistas en los documentos.

## Fuera de alcance

- Login, borrado de cuenta y cambio de correo: no aplican la política ni reciben el componente nuevo.
- Forzar el cambio de contraseña de las cuentas existentes que no cumplen la política.
- Recuperación de contraseña («he olvidado mi contraseña»).
- Listas de contraseñas filtradas o comunes (HaveIBeenPwned u otras) y estimadores de entropía.
- Cambiar el máximo de 128 caracteres, `RequiredUniqueChars` o el bloqueo de Identity.
- La contraseña de canal e2ee y su diálogo.
- `desktop/`, `infra/` y la CSP.

## Referencias

- Plan de referencia de formato: `.claude/plans/002-perfil-y-cuenta/` (donde nacieron el cambio de contraseña y `CurrentPassword`).
- Arquitectura y fases: `plan-arquitectura-y-fases.md` (sección «Próximo sprint»).
- Convenciones, comandos y política de credenciales/PII: `AGENTS.md`.
- Reglas de pruebas de la API: `.claude/skills/pruebas-api/SKILL.md`.
