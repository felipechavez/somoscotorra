# Recuperación de contraseña por correo: requisitos

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md) · [poc.md](poc.md)

Todo se aplica al modo `oidc`. «Cuenta con segundo factor» es la que tiene app de autenticación (TOTP), passkey o códigos de recuperación en Keycloak. Datos de ejemplo ficticios (`usuario@example.com`).

## Requisitos funcionales

### RF-01 Prueba de concepto y puerta

Antes de implementar los incrementos 2 a 5 se comprueba en local, contra Keycloak 26.8.2 y con datos ficticios, lo que el diseño supone (preguntas Q1 a Q10 de [plan.md](plan.md)). Hecho el 26-12-2026: Q1, Q2 y Q3 pasan.

Criterios de aceptación:

- Hay un `poc.md` en esta carpeta con cada pregunta, el comando o los pasos, el resultado y su consecuencia en el diseño.
- Si Q1, Q2 o Q3 (segundo factor en el flujo, denegación sin factor y nueva entrada) fallan, no se sigue: se actualiza el plan y decide el usuario.
- Nada se ejecuta contra producción.

### RF-02 Pedir el enlace

La pantalla de entrada de Keycloak ofrece «¿La olvidaste?» junto a la contraseña. Lleva a una página con un solo campo, «Correo electrónico», el botón «Enviar enlace» y un enlace para volver.

Criterios de aceptación:

- Dado el realm con la recuperación activa, cuando se abre la entrada, entonces aparece «¿La olvidaste?» y su destino es el que da Keycloak (`url.loginResetCredentialsUrl`).
- Dada la recuperación apagada (`resetPasswordAllowed=false`), entonces el enlace no aparece.
- Dada una reautenticación (correo oculto), entonces el enlace tampoco aparece: esa persona ya tiene sesión y dispone de «Cambiar contraseña».
- Cuando se envía el formulario, entonces se muestra «Si hay una cuenta con ese correo, recibirás un enlace para elegir una contraseña nueva. Caduca en 15 minutos. Revisa también el correo no deseado.».
- Dado un campo vacío, entonces hay un error junto al campo y no se envía ningún correo.

### RF-03 Enlace de un solo uso y con caducidad

Criterios de aceptación:

- El enlace apunta al origen público de la app, bajo `/idp/realms/cotorra/`.
- Dado un enlace con más de 15 minutos, cuando se abre, entonces no permite cambiar la contraseña. Si se abrió antes y se termina después, la contraseña tampoco cambia.
- Dado un enlace con el que ya se cambió la contraseña, cuando se vuelve a abrir, entonces no permite cambiarla otra vez.
- Dado un enlace de menos de 15 minutos abierto en el mismo navegador que lo pidió, pasados los 10 minutos del plazo de entrada (D-23), entonces sigue sirviendo (comprobado a los 615, 640, 862 y 870 s). Vale mientras `accessCodeLifespanUserAction` no supere a `accessCodeLifespanLogin` (D-28).
- Dado un enlace caducado o ya usado, entonces la página ofrece volver a la entrada y dice cómo pedir otro (D-35). Las de Keycloak no traen ningún enlace: lo añade el tema.
- Dada una petición `GET` o `HEAD` previa de un analizador de correo, entonces el enlace sigue sirviendo a la persona.
- Dado un cambio de correo posterior al envío y anterior a abrir el enlace, entonces el enlace enviado al buzón antiguo no sirve.

Riesgos asumidos (D-22), acotados por los 15 minutos y el segundo factor: un enlace anterior sin usar sigue valiendo aunque la contraseña se cambie con otro, y cambiar el correo no anula un enlace ya abierto.

### RF-04 El segundo factor es obligatorio y no se toca

Tras abrir el enlace y **antes** de elegir la contraseña, Keycloak pide un segundo factor: TOTP, passkey o código de recuperación.

Criterios de aceptación:

- Dada una cuenta con segundo factor, cuando se abre el enlace, entonces no se llega a la página de contraseña nueva sin superar el segundo factor.
- Dado un código erróneo, entonces la contraseña no cambia.
- Dada una cuenta sin segundo factor, cuando se abre el enlace, entonces se muestra «Esta cuenta aún no tiene un segundo factor y no se puede recuperar por correo. Pide ayuda a un administrador.» y la contraseña no cambia. El aviso solo aparece tras abrir el enlace, nunca al pedirlo, y su página permite volver a Cotorra.
- Dados cinco códigos erróneos, entonces la cuenta queda bloqueada 15 minutos por la protección de fuerza bruta del realm, también para la entrada normal (riesgo asumido, D-22).
- Cuando se completa la recuperación, entonces las credenciales `otp`, `webauthn` y `recovery-authn-codes` son las mismas que antes, salvo el código de recuperación gastado.
- El flujo de recuperación del realm no contiene ningún paso que restablezca el OTP.

### RF-05 Contraseña nueva y nueva entrada

Se usa la página «Elige una contraseña nueva.» del tema, con los requisitos del plan 007: repetición, ojo, barra y lista.

Criterios de aceptación:

- La política es la del realm (`infra/keycloak/realm-cotorra.json:19`), con los mismos mensajes que en la app.
- Cuando se guarda la contraseña, entonces **no** se abre sesión en la app ni en Keycloak (`force-login=true` en el paso de envío): se muestra «Contraseña cambiada» y un enlace para entrar. Las acciones que envía un administrador siguen terminando en «Cuenta actualizada».
- Dada la contraseña nueva, cuando se entra con ella y el segundo factor, entonces se abre la sesión. Con la anterior, se rechaza.
- Aunque Keycloak devolviera al callback una entrada sin `acr` de nivel 2, la API no abre sesión (ya implementado; no debe cambiar).

### RF-06 Cierre de las sesiones de la app

Cuando la contraseña de Keycloak cambia fuera del flujo «Cambiar contraseña» de la app, la API cierra todas las sesiones de esa cuenta. La señal es la fecha de creación (`createdDate`) de la credencial de contraseña, comparada con la última que la API conoce de ese usuario.

Criterios de aceptación:

- Dada una cuenta con sesiones abiertas, cuando la reconciliación ve una fecha posterior a la guardada, entonces rota el sello, revoca todos los refresh de la app, desconecta SignalR y guarda la fecha nueva. Un JWT anterior deja de valer en el acto (`sst`).
- En ese cierre se cierran también las sesiones de Keycloak (mejor esfuerzo), salvo las iniciadas desde el segundo del cambio (D-25).
- Dada una cuenta sin fecha guardada, entonces se guarda la actual y **no** se cierra nada (primera pasada tras desplegar).
- Dada una segunda pasada sin cambios, entonces no hace nada.
- Dada una fecha más antigua que la guardada (copia de Keycloak restaurada), entonces ni se cierra nada ni se reescribe la fecha.
- Dada una entrada cuya autenticación (`auth_time`) es anterior al último cambio de contraseña, o sin `auth_time`, entonces no se abre sesión, se cierra esa sesión de Keycloak y se vuelve a `/login?error=oidc`. La comparación se hace en segundos enteros, para no rechazar una entrada hecha en el mismo segundo.
- Dada una entrada posterior al cambio, entonces primero se cierran las sesiones antiguas y después se abre la nueva, que no se cierra en la siguiente pasada.
- Dada una contraseña temporal o la acción obligatoria `UPDATE_PASSWORD`, cuando la persona la cambia durante la entrada, entonces la entrada no se rechaza.
- Dado el cambio desde la app (`action=update_password`), entonces la sesión actual se conserva, también tras la siguiente pasada, solo si se cumple todo esto: `auth_time` es entre 0 y 2 s posterior a la fecha de la credencial, esa fecha se pudo leer y el sello se rotó. Si no, la siguiente pasada la cierra, que es el lado seguro. También se cierra si la reconciliación pasa entre el cambio y el callback.
- Dado un fallo al leer la credencial en una entrada, entonces la entrada sigue adelante y lo corrige la reconciliación, salvo que ya haya una fecha guardada posterior a `auth_time`: entonces se rechaza. En la reconciliación, el fallo de un usuario no impide revisar a los demás.
- Dada una cuenta borrada o deshabilitada, entonces no se consulta. En `local` y `dual` no se hace nada.

Lo que **no** queda garantizado:

- **Renovación simultánea (D-24):** un refresh que rota justo durante la revocación sobrevive. «Revoca todos los refresh» no se cumple en esa carrera, que se corrige fuera de este plan.
- **Entrada a medias (D-23):** una entrada empezada con la contraseña antigua y terminada después del cambio se admite y no se cierra. Exige también el segundo factor. La ventana es de 30 minutos, y de 10 desde que se ejecuta el comando de T-07.
- **URL manipulada (D-23):** quien tenga la contraseña antigua, el segundo factor y una sesión abierta puede conservarla si falsea el resultado de `update_password` hasta 2 s después de un restablecimiento ajeno.
- **Cambios anteriores a la primera pasada:** un restablecimiento hecho antes de ella no cierra las sesiones que ya estaban abiertas, porque aún no hay fecha con la que comparar.

### RF-07 Correo de recuperación

Cambiado en parte el 27-12-2026: el correo HTML lleva una imagen, el logo ([ficha 018](../018-correo-de-recuperacion-con-logo/odd.md)).

Criterios de aceptación:

- Asunto «Restablece tu contraseña de Cotorra», en español, con versión HTML y de texto plano y el mismo contenido.
- Contiene: qué se ha pedido, el enlace, cuánto dura, que se pedirá el segundo factor y qué hacer si no lo pidió la persona («Ignora este correo: tu contraseña no cambia»).
- No contiene el nombre visible, la dirección, imágenes, fuentes, estilos externos ni píxeles de seguimiento. La única URL es el enlace.
- Remitente «Cotorra» con la dirección de `SMTP_FROM`.

### RF-08 SMTP y realm ya importado

Criterios de aceptación:

- Las variables son `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY` (`starttls`, `ssl` o `none`), `SMTP_FROM`, `SMTP_USER` y `SMTP_PASSWORD`, vacías en los archivos de ejemplo.
- El comando `idp-admin recovery --apply` (D-27) deja en el realm el SMTP, el tema de correo, la duración del enlace (solo la de recuperación), el flujo de recuperación con `force-login=true`, el plazo de entrada (`accessCodeLifespanLogin=600`, D-23) y `resetPasswordAllowed=true`.
- Dado un realm ya configurado, cuando se vuelve a ejecutar, entonces termina con 0 y no duplica nada.
- `--check` no escribe: sale con 0 si todo coincide y con 1 si falta algo, diciendo qué sin mostrar direcciones. Comprueba también `force-login=true`, `accessCodeLifespanLogin=600` y que la contraseña exista si el realm la referencia.
- `--off` solo apaga `resetPasswordAllowed`: el plazo de entrada sigue en 600 s (D-26). No depende de las variables `SMTP_*`.
- Códigos de salida: 0, bien; 1, `--check` con diferencias; 2, configuración no válida o fallo de Keycloak; 64, uso incorrecto (sin acción, con más de una o con otra distinta).
- **Prioridades.** Cada paso del flujo tiene una prioridad explícita, creciente y sin repetir dentro de su nivel. Dado un flujo con prioridades repetidas o desordenadas, entonces `--check` sale con 1 y `--apply` lo reconstruye. Sin ellas, en PostgreSQL el orden de los pasos dependería de las filas.
- Dado `accessCodeLifespanUserAction` mayor que `accessCodeLifespanLogin`, entonces `--check` sale con 1 y `--apply` avisa sin cambiar el valor (D-28).
- **Orden seguro.** `--apply` apaga la función antes de cualquier otra escritura, salvo que el realm ya use el flujo correcto. Si tiene que reconstruir el flujo vinculado, vincula antes `cotorra reset closed`, que deniega todo. Activar es la última escritura.
- Dado un fallo en cualquier escritura antes de terminar, cuando la función estaba apagada o se ha apagado, entonces queda apagada, y repetir el comando completa el trabajo.
- Dado `SMTP_SECURITY=none` con un servidor que no sea el de pruebas local, un puerto o una seguridad no válidos, un valor con caracteres de control o una variable obligatoria vacía, entonces falla con 2 sin enviar ninguna petición a Keycloak.
- Dado `SMTP_USER` sin el indicador de que Keycloak tiene la contraseña (D-30), o el indicador sin `SMTP_USER`, entonces falla con 2 sin tocar el realm. El comando nunca deja `${vault.smtp-password}` en el realm si no hay contraseña: Keycloak arrancaría, pero todos los envíos fallarían.
- El comando no recibe la contraseña SMTP. La credencial del administrador le llega solo por entorno, nunca como argumento, y no aparece en su salida, tampoco si falla.
- Los usuarios, sus credenciales y todo lo del realm que no figura en el segundo criterio no cambian, incluidos los atributos y ajustes hechos a mano.

### RF-09 Entorno local

Criterios de aceptación:

- `infra/docker-compose.yml` incluye Mailpit, con el SMTP solo en la red interna y su buzón en `127.0.0.1:8025`. No está en `infra/docker-compose.prod.yml`.
- `infra/levantar-local.ps1` ejecuta el comando de RF-08 contra el Keycloak local. Repetirlo no falla.
- Ningún correo sale a Internet.

### RF-10 Otro dispositivo y app de escritorio

Criterios de aceptación:

- Dado un enlace abierto en un navegador distinto del que lo pidió, entonces la recuperación se completa igual.
- Al terminar, la página dice que ya se puede volver a Cotorra, en el navegador o en la app de escritorio, y entrar con la contraseña nueva.
- En el escritorio, «¿La olvidaste?» y la petición del enlace ocurren dentro de la ventana, porque es el mismo origen. El enlace del correo se abre en el navegador del sistema. Después se entra desde la ventana sin reinstalar ni publicar una versión nueva.
- Si la página de entrada que quedó abierta ha caducado, ofrece volver a empezar.

### RF-11 Activación y apagado

Criterios de aceptación:

- Dada la versión nueva desplegada sin variables `SMTP_*` y sin ejecutar el comando, entonces todo arranca igual que antes y no aparece «¿La olvidaste?». El plazo de entrada sigue siendo de 30 minutos hasta que se ejecuta `--apply`. Ni `up -d` ni `infra/deploy.sh` arrancan `keycloak-recovery`.
- Cuando se ejecuta `--off`, entonces el enlace desaparece sin desplegar ni reiniciar, y pedir la recuperación por URL directa, con `GET` o con `POST`, no envía correos.
- Dada una contraseña SMTP nueva en `infra/.env`, cuando se ejecuta `docker compose up -d --force-recreate keycloak`, entonces Keycloak usa la nueva. Un `up -d` normal no la aplica.

## Requisitos no funcionales

### RNF-01 Sin enumeración de cuentas

- Dados un correo con cuenta, otro sin ella y uno de una cuenta deshabilitada, entonces el código de estado, la página y el texto son iguales.
- Dado un SMTP que falla, entonces la respuesta también es la misma en los tres casos. Quien pide el enlace no se entera del fallo: solo consta en el log de Keycloak.
- Riesgo asumido (D-22): el tiempo de respuesta sí varía. En la prueba de concepto (Q7) fueron 7 ms de mediana con el SMTP sano y unos 10 s con el SMTP colgado, solo si la cuenta existe.

### RNF-02 Límites y abuso

- Dada una IP con 10 peticiones a `login-actions/reset-credentials` en 15 minutos, **con cualquier método**, entonces la siguiente recibe 429 y no llega a Keycloak. El resto de rutas no se ve afectado.
- Las variantes que Keycloak acepta como la misma ruta (`/` final, `reset%2Dcredentials`, `login%2Dactions`) comparten ese cupo.
- Los `POST` con otras variantes que Keycloak rechaza (`;x=1`, `//`) siguen sujetos, como mínimo, al límite actual de formularios (20 por 60 s). Cambiar mayúsculas tampoco da un cupo aparte.
- Un recorrido completo cabe en el cupo: gasta 3 peticiones con TOTP, 4 con un código erróneo y 5 con código de recuperación.
- El límite sigue desactivándose solo con `RATE_LIMITING_ENABLED=false`, en local.
- No hay límite por cuenta: pueden salir unos 9 correos cada 15 minutos por IP. La guía exige fijar un tope diario en el proveedor de correo.

### RNF-03 Privacidad y logs

- Dado un recorrido completo, una petición con un correo inexistente, un SMTP caído y un destinatario rechazado cuya dirección repite el servidor en su respuesta, entonces los logs de Keycloak, gateway y API no contienen ninguna dirección de correo ni el valor del enlace.
- Dado un fallo de envío, entonces el log de Keycloak conserva el aviso con su código (`KC-SERVICES0029` y `KC-SERVICES0026`), sin la traza de la excepción (D-21).
- Dado el gateway o Keycloak caídos, cuando se abre un enlace, entonces el log de Caddy no contiene el valor de `key`, ni en la URL ni en `Referer`.
- No se añade `jboss-logging` ni se activan eventos. El `KC_LOG_LEVEL` actual no cambia: a `keycloak` se le añade `QUARKUS_LOG_CONSOLE_JSON_EXCLUDED_KEYS=exception` en los dos compose.
- La prueba de fuga se repite al actualizar Keycloak, y la guía lo dice.
- La API registra el cierre de sesiones solo con IDs.
- El proveedor tiene desactivado el seguimiento de clics y aperturas: con él, los enlaces apuntarían a su dominio y cada clic, con el valor secreto, pasaría por sus servidores de seguimiento. El proveedor ve de todos modos el contenido del correo que transporta; por eso el enlace caduca pronto y no basta sin el segundo factor.

### RNF-04 Secretos

- `SMTP_PASSWORD` no aparece en el repositorio, en el realm exportado, en `keycloak.dump`, en los logs, en el entorno del contenedor (`docker inspect`) ni en la lista de procesos. En el realm solo queda la referencia `${vault.smtp-password}`.
- `SMTP_PASSWORD` tampoco llega a ningún contenedor de la API, ni al de servicio ni a `keycloak-recovery`.
- El secreto del administrador temporal de producción va solo por entorno, y esa cuenta se borra al terminar. Solo lo reciben los contenedores de un solo uso: la API en servicio no lo tiene, tampoco en desarrollo, y los permisos de `cotorra-admin` no cambian.
- `node .githooks/scan-leaks.mjs --all` termina en verde.

### RNF-05 Pruebas

- El código de `api/` lleva las categorías de `.claude/skills/pruebas-api/SKILL.md`; las cinco primeras son obligatorias, también en el gateway.
- La suite de la API tarda, sin carga en el equipo, 213 s o menos (lo que tardaba `HEAD` antes del incremento 2). Si no lo cumple, se mide qué lo causa y se explica en T-07.
- El tema se prueba con Vitest y el recorrido real con Playwright en `oidc`, leyendo el correo de Mailpit. La CI no ejecuta las e2e: se ejecutan en local y se anota el resultado.

### RNF-06 Accesibilidad y CSP

- Las páginas nuevas usan `AuthLayout`, `Field` y los componentes del plan 007, con un solo `h1`, errores enlazados al campo, avisos con `role="status"` o `role="alert"` y uso completo con teclado.
- La CSP de `/idp` no cambia (`infra/Caddyfile:103`) y no hay violaciones en el recorrido.

### RNF-07 Despliegue y documentación

- La migración de la base es aditiva: la versión anterior de la API funciona con ella.
- `infra/PRODUCCION.md` explica requisitos de DNS (SPF, DKIM y DMARC), activación, comprobaciones, apagado, cambio de la contraseña SMTP, soporte a personas sin segundo factor, efecto en la vuelta atrás y qué detecta y qué no el cierre de sesiones de RF-06.
- `infra/DESARROLLO-LOCAL.md`, `docs/referencia.md`, `README.md` y `AGENTS.md` quedan al día.
