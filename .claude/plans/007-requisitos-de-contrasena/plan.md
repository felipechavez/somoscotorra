# Requisitos de contraseña: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Las rutas de la API son relativas a `api/src/SomosCotorra.Api/`, las de pruebas de la API a `api/tests/SomosCotorra.Api.Tests/` y las de la web a `web/`, salvo que se indique otra cosa. Las líneas citadas son las del commit `1caeca3`; el cambio está en curso y pueden haberse movido.

## Hechos del código que condicionan el diseño

### API

- Identity se configura en `Program.cs:147-158`: `RequiredLength = 10` (línea 150) y `RequireDigit`, `RequireLowercase`, `RequireUppercase` y `RequireNonAlphanumeric` a `false` (líneas 151-154). Activar esas cuatro opciones implementa RF-01 sin código propio: el `PasswordValidator` de Identity considera dígito, minúscula y mayúscula solo los rangos ASCII `0-9`, `a-z` y `A-Z`, y «no alfanumérico» a cualquier otro carácter; la longitud es `string.Length`. `RequiredUniqueChars` queda en su valor por defecto (1).
- El registro valida obligatoria y máximo de 128 antes de abrir la transacción (`Auth/AuthEndpoints.cs:53-54`), consume la invitación (`:69`) y crea el usuario con `users.CreateAsync(user, password)` (`:75`). Cualquier fallo que no sea de duplicado se traduce en un único mensaje en `password` (`:76-82`, texto en `:81`) y la transacción se revierte, así que la invitación no se consume (comentario en `:78`).
- El cambio de contraseña valida obligatoria y máximo (`Account/AccountEndpoints.cs:105-108`), verifica la actual con `CurrentPassword.VerifyAsync` (`:116`, cuenta fallos) y solo después llama a `ChangePasswordAsync` (`:117`); si falla, un único mensaje en `newPassword` (`:118-121`, texto en `:120`) sin sumar fallo ni rotar el stamp ni revocar sesiones (eso va después, `:124-132`).
- El login solo comprueba obligatoria y máximo (`Auth/AuthEndpoints.cs:104-105`) y `CheckPasswordAsync`; el cambio de correo (`AccountEndpoints.cs:83`) y el borrado (`:168`) usan `CurrentPassword.VerifyAsync`. Ninguno pasa por el `PasswordValidator`, así que las cuentas existentes siguen entrando (RF-04) sin tocar esos endpoints.
- El único punto de la API que fija contraseñas es `users.CreateAsync` del registro; no hay semillas. En las pruebas, `ApiFactory.CreateUserAsync` crea usuarios con `users.CreateAsync(user, TestPass)` (`Support/ApiFactory.cs:120`) y `TestPass` (`:36`) no tiene mayúscula, número ni símbolo: con la política nueva **todas** las pruebas que crean usuarios fallarían hasta cambiarla.
- Otras contraseñas de prueba afectadas: `AccountTests.cs:23` (`NewPass`, sin mayúscula ni símbolo válido para la nueva política), `AccountTests.cs:261`, `AuthTests.cs:85` y `ValidationContractTests.cs:174`, `:183`, `:293` (valor corto, sigue siendo inválido); el mensaje esperado está en `ValidationContractTests.cs:40`. Las constantes `WrongPass` (`AccountTests.cs:22`, `AuthTests.cs:17`, `ForwardedHeadersTests.cs:17`, `ValidationContractTests.cs:30`) se usan como contraseña errónea y no necesitan cumplir la política.
- El escáner de fugas marca un literal de 8 o más caracteres asignado a un nombre que termine en `passw(or)d`, `contraseña`, `clave`, `secret`… (`.githooks/lib/leak-rules.mjs:36-41`). `TestPass` y `NewPass` no terminan en esas palabras; un nombre como `TestPassword` o un objeto anónimo `newPassword = "<literal de 8+>"` sí se marcarían.

### Web

- `Field` (`src/components/Field.tsx:9-19`) calcula `aria-describedby` con el error y la pista (`:11`) y después hace `{...input}` sobre el `<input>` (`:15`): un `aria-describedby` pasado por props **sustituiría** al calculado y el error dejaría de estar enlazado. Hay que extraerlo de las props y combinarlo.
- `RegisterForm` (`src/pages/AuthPages.tsx:73-112`) tiene un único campo «Contraseña» con la pista «Mínimo 10 caracteres.» (`:102`) y envía sin validar en el cliente (`:83-94`); el formulario es `noValidate` (`:99`). Lo usan `/register` (`:114-120`) y `/invite/:code` sin sesión (`:148`).
- `PasswordForm` (`src/account/AccountSection.tsx:162-207`) ya tiene «Repite la contraseña nueva» y comprueba la coincidencia al enviar (`:176-179`, mensaje «Las contraseñas no coinciden.»); «Contraseña nueva» tiene la misma pista (`:200`).
- Iconos propios con `Glyph` y `aria-hidden` en `src/components/icons.tsx` (sin librería de iconos). `.visually-hidden` existe en `src/styles.css:115`; `.field`, `.field-error` y `.hint` en `:150-154`.
- La CSP tiene `style-src 'self'` (`infra/Caddyfile:75`): estilos por clases y `data-*`, sin `style` en línea.
- No existe prueba Vitest de `AuthPages`; el cambio de contraseña se prueba en `src/pages/UserSettingsPage.test.tsx:142-170` con valores ficticios que no cumplen la política nueva.

### e2e

- `secretoAleatorio` (`web/e2e/support.ts:56-59`) devuelve un prefijo fijo con mayúscula, minúscula y símbolo más 18 caracteres hexadecimales aleatorios: **no garantiza un dígito**. Lo usan `nuevaCuenta` (`:47-54`), `global-setup.ts:39-40` (usuario base) y `perfil.spec.ts:144`, `:171-172`, `:248`.
- Rellenan la contraseña del **registro** con `getByLabel("Contraseña")` sin `exact`: `support.ts:200` (`registrarPorUi`), `sesion.spec.ts:104` y `flujos.spec.ts:43`. Playwright compara por subcadena sin distinguir mayúsculas, así que con el componente nuevo coincidiría con «Repite la contraseña», el botón «Mostrar contraseña» y la lista «Requisitos de la contraseña» (violación de modo estricto).
- Las del **login** (`sesion.spec.ts:75`, `:91`; `perfil.spec.ts:94`) no cambian: el login no lleva ojo ni lista. `perfil.spec.ts:147-149` y `:172-174` ya usan `exact: true` en el cambio de contraseña.
- Un usuario base reutilizado (`E2E_BASE_PASSWORD`, `global-setup.ts:61`, o `web/e2e/.auth/`) con contraseña anterior sigue funcionando porque solo inicia sesión.
- `e2ee.spec.ts:174` comprueba el mínimo de 10 de la contraseña de **canal**: no se toca.

## 1. Incremento 1: política en la API

### Opciones de Identity (T-01)

- `Program.cs:151-154`: `RequireDigit`, `RequireLowercase`, `RequireUppercase` y `RequireNonAlphanumeric` a `true`. `RequiredLength` sigue en 10.
- Mensaje de la política (decisión por defecto de [intent.md](intent.md)) en `Auth/AuthEndpoints.cs:81` y `Account/AccountEndpoints.cs:120`. Preferible una constante compartida (p. ej. en `AuthEndpoints`, `internal`) para que no diverjan; si se deja duplicado, `ValidationContractTests` comprueba ambos con el mismo texto.
- No se añade validación propia ni se cambia el orden de las comprobaciones: obligatoria/máximo → (registro: invitación) → Identity.

### Pruebas de la API (T-02, T-03)

Datos de prueba (T-02):

- `ApiFactory.TestPass` y `AccountTests.NewPass` pasan a valores ficticios que cumplen la política. Mantener nombres que no disparen el escáner (no renombrar a `…Password`).
- Para los casos de rechazo, valores construidos por partes o constantes con nombres neutros (p. ej. por la regla que incumplen) en lugar de literales asignados a `password`/`newPassword`.
- `ValidationContractTests.cs:40` con el mensaje nuevo.

Pruebas nuevas o ampliadas (T-03), según `.claude/skills/pruebas-api/SKILL.md`:

1. **Camino exitoso:** registro con contraseña válida → 201 y login; cambio a una nueva válida → 200.
2. **Validaciones:** tabla de casos (falta mayúscula, minúscula, número, símbolo; 9 caracteres) en registro (`password`) y cambio (`newPassword`), con el mensaje exacto.
3. **Casos límite:** 10 caracteres exactos válidos; 128 válida y 129 con el mensaje de máximo; ñ, vocal con tilde y espacio cuentan como símbolo; `Á` no cuenta como mayúscula.
4. **Errores:** registro rechazado por política con invitación de un solo uso → la invitación sigue disponible; cambio rechazado → la contraseña, el stamp y la otra sesión no cambian.
5. **Negativos:** la nueva fuera de política no suma fallos (prueba existente `AccountTests.cs:256-266`, con la nueva forma de los datos); cuenta heredada (hash fijado con `PasswordHasher` sin validador, o `UpdateAsync` con `PasswordHash`) que entra, refresca, cambia el correo, borra la cuenta y usa su contraseña como actual en el cambio.
6. **Interacciones:** logs capturados con `CaptureLoggerProvider` sin la contraseña enviada en un registro y un cambio rechazados.

Ubicación: los casos de contrato de mensajes en `ValidationContractTests.cs`; los de comportamiento en `AuthTests.cs` y `AccountTests.cs` (o una clase nueva `PasswordPolicyTests.cs` si queda más clara; decisión del implementador).

### Revisión (T-04)

`supervisor` revisa el incremento con la petición literal, este plan y el informe del `implementador`.

## 2. Incremento 2: componente y formularios en la web

### Política del cliente (T-05)

- `src/components/passwordPolicy.ts` (nuevo): lista de requisitos (`id`, texto y `test`), `meetsPasswordPolicy`, `passwordStrength` (niveles de RF-05) y los mensajes de política y de no coincidencia. Comentario que lo ata a `Program.cs`.
- Expresiones: `/[A-Z]/`, `/[a-z]/`, `/[0-9]/`, `/[^A-Za-z0-9]/` y `value.length >= 10`.

### Campo y componente (T-06)

- `src/components/Field.tsx`: props opcionales `trailing` (control a la derecha del input, envuelto en `.field-control`) y `children` (contenido bajo el input); `aria-describedby` recibido se **combina** con los ids de error y pista. Sin `trailing` ni `children`, mismo marcado que hoy.
- `src/components/icons.tsx`: iconos de ojo, ojo tachado, check y círculo con `Glyph`.
- `src/components/PasswordField.tsx` (nuevo): `Field` con `type` conmutado, botón del ojo en `trailing` y, en `children`, la barra (`data-level`, cuatro `span`, `aria-hidden`) con el texto del nivel y la lista de requisitos; `aria-describedby` con los ids de fortaleza y lista (`useId`).
- `src/styles.css`: `.field-control` (posición del botón y relleno derecho del input), `.password-toggle`, `.password-strength`/`.password-bar` por `data-level` y `.password-rules` con el estado `met`. Colores con las variables existentes; sin `style` en línea.

### Formularios (T-07, T-08)

- **Registro** (`src/pages/AuthPages.tsx:73-112`): estado `confirm` y errores locales; `PasswordField` para «Contraseña» y `Field` «Repite la contraseña» detrás; en `submit`, validar antes de `setBusy(true)` y salir sin petición si hay errores; el error de la API en `password` se muestra si no hay error local. Se quita la pista.
- **Cambio de contraseña** (`src/account/AccountSection.tsx:162-207`): `PasswordField` para «Contraseña nueva»; la validación del envío añade la política a la coincidencia existente; se quita la pista.

### Pruebas Vitest (T-09)

- `src/components/passwordPolicy.test.ts`: tabla de RF-01 (paridad con T-03) y niveles de RF-05.
- `src/components/PasswordField.test.tsx`: ojo (`type`, `aria-pressed`, no envía el formulario), barra y etiqueta, lista con estado en texto, `aria-describedby` combinado con el error.
- `src/pages/AuthPages.test.tsx` (nuevo): envío válido llama a `register`; política o repetición incorrectas no llaman y muestran el error; `/invite/:code` con los mismos campos.
- `src/pages/UserSettingsPage.test.tsx:142-170`: valores ficticios válidos; caso nuevo de nueva fuera de política sin petición.

### Revisión (T-10)

`supervisor` revisa el incremento.

## 3. Incremento 3: e2e, documentación y cierre

- **e2e (T-11):** `secretoAleatorio` garantiza los cinco requisitos (p. ej. un dígito fijo en el prefijo) y su comentario cita la política; `registrarPorUi` (`support.ts:196-209`), `sesion.spec.ts:99-110` y `flujos.spec.ts:40-44` rellenan «Contraseña» con `exact: true` y «Repite la contraseña» con el mismo valor. Login sin cambios.
- **Documentación (T-12):** `README.md`, sección de cuenta (zona de `README.md:93-109`): párrafo con la política (requisitos, máximo 128, mensaje en `password`/`newPassword`, que login y borrado no la aplican y que el cliente la replica en `web/src/components/passwordPolicy.ts`). No se toca la nota de la contraseña de canal e2ee (`README.md:52`, `:210`).
- **Verificación global (T-13)** y **revisión final (T-14).**

## Archivos afectados

- `api/`: `src/SomosCotorra.Api/Program.cs`, `src/SomosCotorra.Api/Auth/AuthEndpoints.cs`, `src/SomosCotorra.Api/Account/AccountEndpoints.cs`; pruebas `Support/ApiFactory.cs`, `AuthTests.cs`, `AccountTests.cs`, `ValidationContractTests.cs` (y `PasswordPolicyTests.cs` si se crea).
- `web/src/`: `components/Field.tsx`, `components/icons.tsx`, `components/PasswordField.tsx` (nuevo), `components/passwordPolicy.ts` (nuevo), `pages/AuthPages.tsx`, `account/AccountSection.tsx`, `styles.css`; pruebas `components/passwordPolicy.test.ts`, `components/PasswordField.test.tsx`, `pages/AuthPages.test.tsx` (nuevos) y `pages/UserSettingsPage.test.tsx`.
- `web/e2e/`: `support.ts`, `sesion.spec.ts`, `flujos.spec.ts`.
- Documentación: `README.md`. (`plan-arquitectura-y-fases.md` ya tiene la línea del sprint.)

## Riesgos y mitigación

- **Divergencia entre cliente y API.** Si una regla difiere (p. ej. el cliente acepta `Á` como mayúscula), el usuario ve todo en verde y la API responde 400. Mitigación: mismas expresiones ASCII que Identity, tabla de casos compartida en T-03 y T-09 (RNF-01), y el 400 de la API se sigue mostrando en el campo.
- **Todas las pruebas de la API caen por `TestPass`.** Mitigación: T-02 se hace antes que cualquier otra prueba del incremento y se ejecuta la suite completa.
- **Escáner de fugas en los literales de prueba.** Mitigación: nombres neutros o valores construidos por partes; no añadir `scan-ignore` sin permiso del usuario; `node .githooks/scan-leaks.mjs --all` en T-13.
- **`secretoAleatorio` sin dígito.** Fallo intermitente muy improbable pero posible del registro en e2e. Mitigación: dígito fijo en el prefijo (T-11).
- **Selectores e2e ambiguos.** `getByLabel("Contraseña")` coincide con el ojo, la repetición y la lista. Mitigación: `exact: true` en los formularios con `PasswordField`; el login no cambia.
- **`aria-describedby` sustituido.** Con el `{...input}` actual de `Field`, el error dejaría de anunciarse. Mitigación: combinar ids (RF-05) y prueba en T-09.
- **El ojo envía el formulario.** Un `<button>` sin `type` es `submit`. Mitigación: `type="button"` y prueba en T-09.
- **Contraseña visible en el gestor o el corrector.** Con `type="text"` el navegador podría autocorregir o enviar a un corrector. Mitigación: `autoCapitalize`, `autoCorrect` y `spellCheck` desactivados.
- **El código cambia durante la implementación.** Las líneas de este plan son de `1caeca3`; el `supervisor` debe revisar el estado real, no las líneas citadas.
- **Usuarios existentes con contraseñas débiles.** Siguen entrando (decisión del usuario); solo al cambiarla se les exige la política. Riesgo aceptado.

## Verificación

- `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx` (con Docker en marcha).
- En `web/`: `npm run build`, `npm run lint` y `npm test`.
- `npm run test:e2e` con la API levantada con docker compose, `AUTH_COOKIE_SECURE=false` y `RATE_LIMITING_ENABLED=false` en `infra/.env` (solo local, nunca en producción); al menos `sesion`, `flujos` y `perfil`.
- `node .githooks/scan-leaks.mjs --all`.
- Prueba manual en el navegador: registro con una contraseña que va cumpliendo requisitos (lista, barra y etiqueta), ojo con teclado y lector de pantalla, repetición distinta y política incumplida sin petición en la pestaña de red; lo mismo en Configuración de usuario → Mi cuenta. Sin abrir el navegador del usuario ni inyectar teclas en su equipo (lo hace el usuario o Playwright).

## Orden de entrega

Tres incrementos revisables, cada uno con build, pruebas y revisión del `supervisor` (como mucho dos vueltas de cambios antes de consultar al usuario):

- (1) Política en la API (T-01 a T-04).
- (2) Componente y formularios en la web (T-05 a T-10).
- (3) e2e, documentación y cierre (T-11 a T-14).

Los incrementos 1 y 2 son independientes y pueden avanzar a la vez; el 3 necesita ambos. Los comandos de commit se entregan al final (Conventional Commits, sin atribución a IA; p. ej. `feat(api): …` y `feat(web): …`); commit y push los hace el usuario.
