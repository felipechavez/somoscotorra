# Requisitos de contraseña: especificaciones

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

Cada requisito tiene un identificador, una descripción y criterios de aceptación (CA) comprobables. Donde aplica se usa la forma Dado/Cuando/Entonces. Las rutas de la API son relativas a `api/src/SomosCotorra.Api/` y las de la web, a `web/`, salvo que se indique otra cosa. «Contraseña válida» significa, en todo el documento, una que cumple los cinco requisitos de RF-01. Los valores de ejemplo se describen por su forma (p. ej. «10 caracteres sin mayúscula»), nunca con contraseñas literales.

## Requisitos funcionales

### RF-01 Política de contraseñas nuevas

Una contraseña nueva es válida si cumple **todos** estos requisitos:

| Id | Requisito | Regla exacta |
|---|---|---|
| `length` | Al menos 10 caracteres | `length >= 10`, contado en unidades UTF-16 (`.length` en JS, `string.Length` en .NET) |
| `upper` | Una letra mayúscula (A-Z) | al menos un carácter en `A`-`Z` |
| `lower` | Una letra minúscula (a-z) | al menos un carácter en `a`-`z` |
| `digit` | Un número (0-9) | al menos un carácter en `0`-`9` |
| `symbol` | Un símbolo (!, @, #, $...) | al menos un carácter fuera de `A-Z`, `a-z` y `0-9` (la ñ, las letras con tilde y el espacio cuentan como símbolo) |

El máximo de 128 caracteres se mantiene y se valida antes que la política (`Auth/AuthEndpoints.cs:53-54`, `Account/AccountEndpoints.cs:107-108`).

**Criterios de aceptación**

- Dada una contraseña de 10 caracteres con mayúscula, minúscula, número y símbolo, entonces es válida en la web y en la API.
- Dadas cinco contraseñas de 10 o más caracteres a las que les falta exactamente un requisito de composición, o una de 9 caracteres que cumple los cuatro de composición, entonces son inválidas en la web y en la API.
- Dada una contraseña cuyo único «símbolo» es una ñ, una vocal con tilde o un espacio, entonces es válida en ambos lados.
- Dada una contraseña cuya única «mayúscula» es una letra con tilde (`Á`), entonces **no** cumple `upper` en ninguno de los dos lados (cuenta como símbolo).

### RF-02 La API exige la política en el registro

`POST /api/auth/register` aplica la política de RF-01 mediante las opciones de Identity (`Program.cs:147-158`).

| Caso | Respuesta |
|---|---|
| Contraseña válida (con invitación válida o primer usuario) | 201, como hoy |
| Vacía o de más de 128 caracteres | 400 en `password` con el mensaje actual de obligatoria/máximo (sin cambios) |
| Incumple algún requisito de RF-01 | 400 en `password` con el mensaje de la política (decisión por defecto de [intent.md](intent.md)) |
| Sin invitación con usuarios existentes, aunque la contraseña sea débil | 403, como hoy (la política se comprueba al crear el usuario, después de la invitación) |

**Criterios de aceptación**

- Dada una invitación válida y una contraseña sin símbolo, entonces 400 con `errors.password` igual al mensaje de la política, el usuario no se crea y **la invitación no se consume** (la transacción se revierte, `Auth/AuthEndpoints.cs:78`).
- Dada una contraseña válida, entonces 201 y el login posterior con ella funciona.
- Dado el mensaje de la política, entonces es idéntico en `AuthEndpoints.cs` y `AccountEndpoints.cs` (una sola constante o el mismo texto comprobado por `ValidationContractTests`).

### RF-03 La API exige la política en el cambio de contraseña

`POST /api/auth/password` aplica la política a `newPassword` (vía `ChangePasswordAsync`, `Account/AccountEndpoints.cs:117`). La contraseña **actual** no se valida contra la política.

| Caso | Respuesta |
|---|---|
| Actual correcta y nueva válida | 200 `AuthResponse`, como hoy |
| Actual correcta y nueva que incumple RF-01 | 400 en `newPassword` con el mensaje de la política; **no** suma fallo de Identity |
| Actual errónea | 400 en `currentPassword`, como hoy (cuenta como fallo) |

**Criterios de aceptación**

- Dada una nueva sin número, entonces 400 en `newPassword`, la contraseña no cambia, el `SecurityStamp` no rota y la otra sesión del usuario sigue viva (su refresh funciona).
- Dados 6 intentos con la actual correcta y una nueva fuera de política, entonces el contador de fallos sigue en 0 y el login con la actual funciona (amplía la prueba existente `AccountTests.cs:256-266`).
- Dada una cuenta cuya contraseña actual no cumple la política (cuenta heredada), cuando la usa como actual y propone una nueva válida, entonces 200.

### RF-04 Login y borrado de cuenta no aplican la política

**Criterios de aceptación**

- Dada una cuenta heredada (su hash se fijó con una contraseña de 10 caracteres sin mayúscula, número ni símbolo, sin pasar por el validador de Identity), cuando inicia sesión, entonces 200 y el refresh funciona.
- Dada esa misma cuenta, cuando pide `POST /api/auth/delete-account` con su contraseña y `ELIMINAR`, entonces 204.
- Dada esa misma cuenta, cuando cambia el correo con su contraseña actual, entonces 200.

### RF-05 Componente de contraseña nueva

`src/components/PasswordField.tsx` (nuevo), reutilizable, construido sobre `Field` (`src/components/Field.tsx`):

- Input con `type="password"` por defecto y `autoComplete="new-password"` lo pasa el formulario.
- **Botón del ojo** dentro del campo, a la derecha: `type="button"` (no envía el formulario), nombre accesible «Mostrar contraseña», `aria-pressed` con el estado y `title` que alterna «Mostrar contraseña» / «Ocultar contraseña». Al pulsarlo, el input pasa a `type="text"` y vuelve con otra pulsación; el valor y el foco del input no se pierden. Con el texto visible el input lleva `autoCapitalize="none"`, `autoCorrect="off"` y `spellCheck={false}`.
- **Barra de fortaleza** de 4 segmentos decorativa (`aria-hidden`) más un texto con la etiqueta del nivel, precedido de un texto oculto «Seguridad de la contraseña: ».
- **Lista de requisitos** (`<ul aria-label="Requisitos de la contraseña">`) con los cinco textos de RF-01 en ese orden; cada elemento lleva un icono de check (cumplido) o de círculo (pendiente) y un texto oculto « (cumplido)» / « (pendiente)».
- El input queda descrito (`aria-describedby`) por el texto de fortaleza, la lista **y** el error del campo si lo hay: los ids se **combinan**, no se sustituyen.
- La barra y la lista se actualizan en cada pulsación.

**Niveles de fortaleza** (`passwordStrength`, decisión por defecto):

| Requisitos cumplidos | Nivel | Etiqueta |
|---|---|---|
| campo vacío | 0 | ninguna visible (texto oculto «sin evaluar») |
| 1 o 2 | 1 | Débil |
| 3 | 2 | Media |
| 4 | 3 | Buena |
| 5 | 4 | Fuerte |

**Criterios de aceptación**

- Dado el campo vacío, entonces ningún segmento está encendido y los cinco requisitos están pendientes.
- Dado un valor que cumple 4 requisitos, entonces la etiqueta es «Buena» y 3 segmentos están encendidos; nunca «Fuerte» sin los cinco.
- Dado un valor que cumple los cinco, entonces «Fuerte», 4 segmentos y los cinco requisitos marcados como cumplidos (icono y texto oculto).
- Dado el botón del ojo, cuando se pulsa dentro de un `<form>`, entonces no se envía el formulario, el input pasa a `type="text"` y `aria-pressed="true"`; otra pulsación lo devuelve a `password`.
- Dado un error de campo, entonces `aria-describedby` del input contiene el id del error, el de la fortaleza y el de la lista.
- `Field` sigue funcionando igual para los usos existentes (sin `trailing` ni `children` no cambia su marcado).

### RF-06 Registro con la política y «Repite la contraseña»

`RegisterForm` (`src/pages/AuthPages.tsx:73-112`), usado por `/register` y por `/invite/:code` sin sesión:

- «Contraseña» pasa a ser `PasswordField` (sin la pista «Mínimo 10 caracteres.»).
- Nuevo campo «Repite la contraseña» (`type="password"`, `autoComplete="new-password"`), justo después.
- Al enviar: si la contraseña no cumple RF-01, error de política en «Contraseña»; si la repetición no coincide, «Las contraseñas no coinciden.» en «Repite la contraseña». Con cualquiera de los dos errores no se llama a `register` ni se pone `busy`.
- Un 400 de la API en `password` se sigue mostrando en el campo «Contraseña».

**Criterios de aceptación**

- Dado un registro con contraseña válida y repetición igual, cuando se envía, entonces se llama a `register` con la contraseña una sola vez.
- Dada una contraseña sin mayúscula, cuando se envía, entonces se muestra el error de política, no se hace ninguna petición y el botón sigue activo.
- Dada una repetición distinta, cuando se envía, entonces se muestra «Las contraseñas no coinciden.» y no se hace ninguna petición.
- Dado un error previo corregido, cuando se vuelve a enviar con datos válidos, entonces los errores desaparecen y la petición sale.
- Dado `/invite/:code` sin sesión, entonces el formulario tiene los mismos campos y el código relleno.

### RF-07 Cambio de contraseña con la política

`PasswordForm` (`src/account/AccountSection.tsx:162-207`):

- «Contraseña nueva» pasa a ser `PasswordField` (sin la pista «Mínimo 10 caracteres.»).
- «Contraseña actual» y «Repite la contraseña nueva» siguen como `Field` simples.
- Al enviar: política en «Contraseña nueva» y coincidencia en «Repite la contraseña nueva» (hoy solo se comprueba la coincidencia, `AccountSection.tsx:176-179`). Con cualquier error no se llama a `accountApi.changePassword`.
- La contraseña actual no se valida contra la política en el cliente.

**Criterios de aceptación**

- Dada una nueva sin símbolo y repetición igual, cuando se envía, entonces error de política en «Contraseña nueva» y ninguna petición.
- Dada una nueva válida y repetición distinta, entonces «Las contraseñas no coinciden.» y ninguna petición.
- Dada una actual que no cumple la política (cuenta heredada) y una nueva válida, entonces la petición sale.
- Las pruebas existentes de `UserSettingsPage.test.tsx:142-170` siguen verdes con valores ficticios que cumplan la política.

## Requisitos no funcionales

### RNF-01 Paridad cliente y API

- Las reglas del cliente viven en un único módulo (`src/components/passwordPolicy.ts`, nuevo) que exporta los requisitos, `meetsPasswordPolicy`, `passwordStrength` y los mensajes; los dos formularios lo importan.
- El módulo documenta que debe coincidir con las opciones de Identity de `Program.cs`.

**Criterios de aceptación**

- Una prueba Vitest de `passwordPolicy` cubre la misma tabla de casos que la prueba de la API de RF-01 (los cinco «falta uno», 9 caracteres, 10 exactos, ñ/tilde/espacio como símbolo, `Á` no es mayúscula).
- Ninguna otra parte de `web/src` duplica las expresiones de la política.

### RNF-02 Accesibilidad

- Label asociado al input (lo da `Field`); botón del ojo con nombre accesible, `title`, `aria-pressed` y alcanzable con el teclado.
- El estado de cada requisito y el nivel de fortaleza se transmiten en texto, no solo por color o icono; los iconos son decorativos (`aria-hidden`, como el `Glyph` de `icons.tsx`).
- `:focus-visible` y contraste como el resto de la aplicación; la barra respeta `prefers-reduced-motion` si anima.

**Criterios de aceptación**

- Dado el recorrido con teclado del registro, entonces el orden es correo, nombre, contraseña, botón del ojo, repetición, código y «Crear cuenta», y el botón del ojo muestra el contorno de foco.
- `getByRole("button", { name: "Mostrar contraseña" })` encuentra un único botón por formulario.
- `getByRole("list", { name: "Requisitos de la contraseña" })` contiene cinco elementos con su estado en texto.

### RNF-03 Contrato de pruebas y datos de prueba

- Las contraseñas de prueba de la API, Vitest y e2e cumplen la política; las que prueban el rechazo describen en su nombre qué regla incumplen.
- `secretoAleatorio` (`web/e2e/support.ts:56-59`) garantiza los cinco requisitos en **cada** llamada (hoy no garantiza un número: el sufijo hexadecimal aleatorio puede no tener dígitos).
- Las e2e que rellenan la contraseña del registro usan `exact: true` y rellenan también «Repite la contraseña»: con el ojo y la lista, `getByLabel("Contraseña")` sin `exact` coincide además con «Repite la contraseña», el botón «Mostrar contraseña» y la lista «Requisitos de la contraseña».
- Los literales de prueba de 8 o más caracteres asignados a nombres que terminan en `password`/`contraseña`/`clave`/`secret` los marca el escáner de fugas (`.githooks/lib/leak-rules.mjs:36-41`): se usan nombres neutros o se construyen en tiempo de ejecución, sin `scan-ignore` salvo permiso del usuario.

**Criterios de aceptación**

- `dotnet test api/SomosCotorra.slnx`, `npm test` y `npm run test:e2e` en verde.
- `node .githooks/scan-leaks.mjs --all` limpio.
- Las e2e de login (`sesion.spec.ts:75`, `:91`; `perfil.spec.ts:94`) no cambian.

### RNF-04 Privacidad

- Las contraseñas no aparecen en logs de la API (ni en el 400 de la política) ni en la consola del cliente.
- La validación del cliente no hace peticiones: no hay comprobación remota de contraseñas filtradas.

**Criterios de aceptación**

- Una prueba con `CaptureLoggerProvider` (`api/tests/SomosCotorra.Api.Tests/Support/ApiFactory.cs`) durante un registro y un cambio rechazados por la política comprueba que los logs no contienen la contraseña enviada.

### RNF-05 Restricciones

- Sin paquetes NuGet ni npm nuevos. La CSP y `infra/` no cambian; `desktop/` no cambia.
- Estilos solo en `src/styles.css` con clases y `data-level` (sin `style` en línea).
- `dotnet build api/SomosCotorra.slnx`, y desde `web/` `npm run build` y `npm run lint` en verde.
- La documentación que cita la política (`README.md`) coincide con la implementación.

**Criterios de aceptación**

- `git diff` de `web/package.json`, `web/package-lock.json` y de los `.csproj` vacío.
- `git diff --stat` sin archivos en `infra/` ni en `desktop/`.
