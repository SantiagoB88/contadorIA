# Estado · 16/11/2026 (entrega 5 + mejoras del primer testing con usuarios)

## Fecha mínima de ARCA antes de emitir ✅ (02/12/2026, rama `feat/piloto-vps`)

Caso real: la Factura C a ALIANCERS (fecha 01/12) fue rechazada por ARCA con el error 10016 porque la última autorizada en el punto de venta 1 (N° 1) es del 02/12. Verificado en el VPS con FECompUltimoAutorizado (último = 1) y FECompConsultar (2 y 3 no existen): no tiene CAE ni hay duplicado.

- **Al emitir** (`arca-emit.ts`): si ya hay autorizadas, se consulta en ARCA la fecha de la última; si la del borrador es anterior, no se pide el CAE, vuelve a borrador y dice desde qué fecha se puede (web y bot). Si esa consulta falla, se sigue y valida ARCA.
- **En pantalla** (`arcaMinDate`, según lo guardado): el campo de fecha de Nueva factura / Editar no deja elegir antes de la última autorizada y explica por qué; la revisión del borrador avisa en rojo "ARCA no va a aceptar esta fecha".
- Prueba nueva W1b (doble de ARCA): con fecha de ayer no llega a ARCA y queda en borrador sin número ni CAE.
- **Probado:** typecheck; `npm run verify` 170 OK + ARCA 10 OK; `next build` OK; navegador sobre la versión compilada 29 OK + 1 omitida. No probado contra ARCA real (se probó con el doble).

## Avisos de facturación según el modo real ✅ (02/12/2026, rama `feat/piloto-vps`)

En producción, Facturas y Nueva factura seguían diciendo "Facturación sin conexión con ARCA… simulada" aunque al confirmar se pedía el CAE a ARCA producción (el aviso era fijo). Ahora salen de `billingModeFor(cuit)` (`src/modules/billing/mode.ts`), que usa la misma decisión que la emisión (`wsfeFor`): producción, homologación o simulada.

- **Producción:** aviso "Facturación con ARCA"; en Confirmar, texto resaltado (factura real, no se borra, se anula con nota de crédito), botón "Emitir con ARCA (factura real)" y confirmación antes de enviar. Subtítulo con el punto de venta real y filtro "Autorizadas por ARCA".
- **Homologación:** "Facturación de prueba con ARCA", botón "Emitir prueba con ARCA". **Simulada:** igual que antes ("Confirmar emisión simulada").
- **Razón social:** el formulario nunca la completa solo (no hay consulta al padrón en la factura); el texto ahora dice eso, sin "todavía no está conectada".
- **Bot:** "Conocer el servicio" ya no dice "No hay conexión con ARCA".
- **Probado:** typecheck; `npm run verify` 169 OK (nueva F-MODO) + ARCA 10 OK; `next build` OK; navegador sobre la versión compilada 28 OK + 1 omitida; la pantalla visual del cliente dio una vez el #418 intermitente de Movimientos (backlog) y pasó al repetirla (3/3). No probado: el aviso de producción en el VPS (lo dice la configuración, no una prueba en pantalla).

## Clave fiscal guardada y cifrada ✅ (02/12/2026, rama `feat/piloto-vps`)

Pedido del usuario (se le recomendó la delegación en ARCA y prefirió tenerlo igual).

- **Cliente:** Mi perfil → pestaña "Clave fiscal". Por cada CUIT con acceso: guardar (con casilla de consentimiento), reemplazar o borrar. Nunca la vuelve a ver; ve cuándo la guardó y la última vez que el estudio la vio.
- **Estudio:** en la ficha del contribuyente, tarjeta "Clave fiscal guardada": "Ver clave fiscal" pide la contraseña del administrador (con límite de intentos), la muestra 60 segundos con "Copiar" y "Ocultar ahora". Cada vista: auditoría `FISCAL_KEY_VIEWED` y correo al cliente (sin la clave). También la puede borrar.
- **Cifrado:** AES-256-GCM, IV al azar en cada guardado, datos asociados `estudio:contribuyente` (una fila copiada a otro contribuyente no abre). Llave `FISCAL_VAULT_KEY` (32 bytes en base64) del entorno; sin ella la función está apagada. Tabla nueva `FiscalCredential` (SCHEMA_VERSION `clave-fiscal-1`). No viaja en la copia de la demo de Vercel.
- **Textos:** Mi perfil ya no dice "no guarda tu clave fiscal"; la configuración dice que nunca se pide por WhatsApp ni por mensaje. El bot no cambia.
- **Probado:** typecheck; `npm run verify` 168 OK (nuevas V1 cifrado/alteración/otra llave, V2 sin llave, V3 permisos, contraseña, auditoría, correo sin la clave, reemplazo y borrado) + ARCA 10 OK; `next build` OK; navegador sobre la versión compilada (copia fuera de OneDrive, con `PUBLIC_DEMO_TOOLS=1` y `ENABLE_BOT_SIMULATOR=1`) 29 OK y 1 omitida, con el recorrido nuevo cliente guarda → estudio ve con contraseña (y rechazo con la incorrecta) → cliente borra. `next dev` en la copia falla al compilar `node:child_process` de `wsaa.ts` (ya pasaba; no es de este cambio). No probado: en el VPS.
- **Pendiente en el VPS:** generar la llave (`openssl rand -base64 32`), agregarla como `FISCAL_VAULT_KEY=` en `/etc/contadorsmart/contadorsmart.env` y guardar una copia fuera del servidor.

## Nota de crédito C, aviso de ARCA sin certificado y tarjeta de contacto ✅ (01/12/2026, rama `feat/piloto-vps`)

Surgieron del testing del 01/12: "La consulta a ARCA todavía no está habilitada" y facturas "sin validez fiscal" (falta el certificado de ARCA en el VPS: es un trámite, el código ya está), y el número de prueba de Meta (+1 555) que no se puede renombrar.

**Certificado de homologación instalado en el VPS (01/12/2026, lo hizo el usuario con la guía).** Alias WSASS `ContadoriaHomo1`, CUIT 23447883449, autorizado para `ws_sr_constancia_inscripcion` y `wsfe`. El diagnóstico dio ticket de acceso OK en los dos servicios; el padrón de prueba responde "No existe persona con ese Id" (normal en homologación). Se emitió la primera Factura C de prueba: la última autorizada en el punto de venta 1 pasó de 0 a 1 (consulta directa a ARCA). Falta probar la nota de crédito contra ARCA.

**PDF rediseñado y PDF adjunto por WhatsApp (01/12/2026).** A4 con letra C, número, fecha y total grandes; emisor y receptor en dos bloques; importes alineados; CAE y vencimiento juntos; período de servicios si quedó guardado (campo nuevo, `SCHEMA_VERSION` factura-periodo-1); conceptos largos y varias páginas. El ambiente sale del registro de la factura; en homologación, franja "HOMOLOGACIÓN · SIN VALIDEZ FISCAL" y sin QR. "Consumidor final" ya no se repite. El bot manda el PDF como documento después de autorizar ("Factura de prueba autorizada en homologación"), ofrece "Reenviar PDF" (sin otro CAE) y, si el adjunto falla, avisa con el enlace. Nuevo `scripts/arca-consultar-comprobante.ts` (FECompConsultar, solo lectura). Probado: `npm run verify` 174 OK + ARCA 10 OK, typecheck. Después: `next build` OK y e2e sobre la versión compilada 27 OK + 1 omitida; la pantalla de movimientos del cliente dio una vez el error de hidratación de React #418 y pasó al repetirla (intermitente, no la tocó esta entrega: queda en el backlog). No probado: envío real del documento a Meta.

**Certificado de producción instalado (01/12/2026, sin activar).** Alias ARCA `ContadorSmartProd`, CUIT 23447883449, vigente hasta el 30/11/2028; `/etc/contadorsmart/arca/prod.crt` corresponde a `prod.key`. Consulta de solo lectura (`scripts/arca-produccion-consulta.ts`, variables ARCA_PROD_* pasadas en el comando, sin tocar el .env): ticket WSAA de producción OK para wsfe; FEParamGetPtosVenta devuelve el punto 1 "CAE - Monotributo", no bloqueado, sin baja; FECompUltimoAutorizado Factura C punto 1 = 0. La app sigue en HOMOLOGACION.

**Facturación en PRODUCCIÓN activada (02/12/2026, la hizo el usuario con la guía).** En el VPS: `ARCA_WSFE_ENV=PRODUCCION`, `ARCA_PROD_CUIT=23447883449`, `ARCA_PROD_CERT`/`ARCA_PROD_KEY` en `/etc/contadorsmart/arca/prod.*`, `ARCA_PROD_PTO_VTA=1`; copia del env anterior en `/root/contadorsmart.env.antes-produccion`. Diagnóstico: ticket WSAA OK, FEDummy OK, última Factura C de producción en el punto 1 = 0. Solo el CUIT del certificado factura de verdad; los demás siguen simulados. El padrón sigue en HOMOLOGACION (para producción falta autorizar `ws_sr_constancia_inscripcion` al certificado de producción en el Administrador de Relaciones). Pendiente: primera factura real y su verificación con FECompConsultar.

**Facturas de producción suman como ingreso (01/12/2026).** Una factura AUTORIZADO suma en Mi resumen, Mis ingresos, la categoría y el bot solo si su registro dice PRODUCCION (la nota de crédito de producción resta); las de homologación nunca suman. La pantalla de la factura lo dice ("Suma en tus ingresos"). Prueba nueva W10. Probado: typecheck y `npm run verify` 175 OK + ARCA 10 OK (en una corrida anterior falló una vez M10, pedido de ayuda con dos clics a la vez, sin relación con este cambio: pasó al repetir). No probado: build ni e2e de este cambio.

- **Nota de crédito C** (`invoiceType` "NC", código 13): en la factura emitida, "Anular con nota de crédito" (motivo + confirmación). Anula por el total, con la fecha de hoy y el mismo receptor; numeración propia; una sola por factura (bloqueo `nc|factura`). Si la factura tiene CAE se pide a ARCA en el mismo ambiente con la factura asociada (`CbtesAsoc`); si fue simulada, se simula; si la factura tiene CAE y hoy no hay conexión, no se emite (nunca se simula). Resta en el tablero, Mis ingresos y el bot. PDF "NOTA DE CRÉDITO C" con el comprobante asociado y el motivo. Columnas nuevas `Invoice.creditForId` y `creditReason` (SCHEMA_VERSION `nota-credito-1`; se agregan solas, sin borrar datos: probado con una base vieja). En el bot se ve, pero se emite desde la web.
- **ARCA sin certificado:** la tarjeta "Situación en ARCA" ya no ofrece el botón ni muestra un error rojo: explica que la conexión todavía no está activa; el estudio ve qué variable falta. El bot no ofrece "Actualizar desde ARCA".
- **Tarjeta de contacto "ContadorIA":** con `WHATSAPP_PUBLIC_NUMBER`, el bot manda la tarjeta al vincular un número o terminar el alta, y Mi perfil → WhatsApp ofrece "Guardar ContadorIA en mis contactos" (`/contacto.vcf`). WhatsApp no permite agendarse solo.
- **No probado contra ARCA:** el orden de `CbtesAsoc` en el pedido sigue el esquema de WSFEv1 (después de `CondicionIVAReceptorId`); se prueba con el certificado de homologación. La tarjeta de contacto no se probó con Meta.
- Pruebas: `npm run verify` 162/162 (nuevas NC1, CT1, AR0, W7, W8) + `tests/arca.ts` 10/10; typecheck OK; `next build` OK; navegador (versión compilada, copia fuera de OneDrive) 28 OK y 1 omitida (Vercel), con la anulación nueva en el recorrido del facturador. Revisado a ojo: factura anulada, nota de crédito enlazada y tarjeta de ARCA sin certificado.

## Cinco mejoras sin dependencias externas ✅ (30/11/2026, rama `feat/piloto-vps`)

- **WhatsApp:** los mensajes de Meta que fallaron (o quedaron a medias por un reinicio) se reintentan solos cada 2 minutos, dentro del mismo proceso (`src/instrumentation.ts` → `src/modules/bot/retry-loop.ts`), solo los de las últimas 6 horas. Necesita `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` y `APP_URL`.
- **Bandeja:** búsqueda por número (S-XXXXXX), CUIT con o sin guiones, contribuyente, asunto o quién la creó; páginas de 50.
- **Documentos:** en la ficha, "Corregir" permite reemplazar el archivo o borrarlo, siempre con motivo; queda en la auditoría con el nombre y la huella del anterior. Los adjuntos de solicitudes no se tocan.
- **Facturas:** desde $10.000.000 no se puede facturar a consumidor final sin identificar (al guardar y al emitir). Monto en `src/modules/billing/consumer-threshold.ts`, a confirmar con el estudio.
- **Diseño:** Mi perfil en pestañas (Configuración, Mis datos, Mis CUIT, WhatsApp) con dirección propia; barra inferior fija en el celular (Inicio, Facturas, Solicitudes, Mi perfil; para el estudio: Hoy, Bandeja, Accesos, Mi perfil).
- Pruebas: `npm run verify` 157/157 (nuevas 14b, R6, D5 y consumidor final) + `tests/arca.ts` 10/10; typecheck OK; `next build` OK; navegador (versión compilada, copia fuera de OneDrive) 28 OK y 1 omitida (Vercel).

## Tope de consultas a ARCA en el alta y solicitudes simultáneas ✅ (30/11/2026, rama `feat/piloto-vps`)

- Alta por WhatsApp: cada número puede consultar en ARCA hasta 5 CUIT distintos y 15 consultas en 24 horas (`SIGNUP_LIMIT` en `src/modules/fiscal/padron.ts`); los resultados reutilizados no cuentan. Pasado el tope, el bot avisa y el alta sigue sin verificar. Nueva columna `PadronCheck.requestedFrom` (SCHEMA_VERSION `padron-limite-1`; se agrega sola al arrancar, sin borrar datos).
- El mismo evento de WhatsApp procesado dos veces a la vez ya no da error de clave duplicada: devuelve la misma solicitud (también en "informar pago").
- Pruebas: typecheck OK; `npm run verify` 153/153 (nuevas A5 y R5) + `tests/arca.ts` 10/10.

## Copias de seguridad del piloto 🟡 (30/11/2026, rama `feat/piloto-vps`)

- Copia diaria verificada de la base y de los archivos (`scripts/backup.mjs`, timer de systemd a las 03:30), 14 copias, y restauración segura (`scripts/restaurar-respaldo.mjs`: revisa primero, aparta lo actual sin borrar). Guía: `docs/copias-de-seguridad.md`.
- Probado en la compu con una base aparte (copia, rotación, copia dañada, restauración). **Falta instalarlo en el VPS** (pasos en la guía); el timer no se probó ahí.

## Feedback de testing, entregas 2 a 6 🟡 (30/11/2026, rama `feat/piloto-vps`)

Detalle, configuración del VPS y guion de demo: `docs/entrega-feedback-testing.md`.

- **2. Activación por correo:** sin contraseña por chat; correo con un botón "Activar mi cuenta" (`/activar`, un solo uso, 72 h, se invalida al reenviar o corregir); Reenviar y Corregir correo en el bot.
- **3. Mi resumen:** abre el mes actual; Cambiar período; $0 confirmado / parcial / sin información; Categoría y límites con período evaluado y consultas históricas; textos concretos.
- **4. Documentos:** cuatro opciones, pedido en un toque con número, Otro documento con descripción, sin duplicados, reintento del PDF desde la solicitud.
- **5. Mi estudio:** Nueva consulta y Ver mis solicitudes (por contribuyente).
- **6. Factura C con WSFEv1:** CAE en homologación, estados nuevos, verificación de respuestas perdidas, bloqueo por emisor y punto de venta, PDF con CAE. Probado contra ARCA: `FEDummy` OK y error 600 con token falso.
- **Pruebas:** typecheck OK; `npm run verify` 151/151 + `tests/arca.ts` 10/10; `next build` OK. Navegador (versión compilada, copia fuera de OneDrive): 27 OK, 1 omitida (Vercel) y 1 intermitente ya conocida (hidratación #418 en Mis ingresos, celular), que pasó al repetirla. En modo desarrollo fallan pruebas sueltas por "Unexpected end of JSON input" de Next.
- **Pendiente externo:** certificado WSASS (padrón y `wsfe`), correo real en un celular, WhatsApp real en el VPS. El QR de ARCA ya va en el PDF de facturas autorizadas (probado con datos simulados; falta escanearlo con un CAE real de homologación).

## Feedback de testing, entrega 1: consulta a ARCA al ingresar el CUIT 🟡 (30/11/2026, rama `feat/piloto-vps`)

- **Backend del bot confirmado:** el webhook y el bot están en esta app (`src/modules/bot/`, misma base SQLite/Prisma que el dashboard). El bot de `Mateobonacalza/ContadorSmart` es otro proyecto (Express, datos simulados) y no participa.
- **Hecho:** cliente WSAA + `ws_sr_constancia_inscripcion`/`getPersona_v2` (manual oficial V4.1), ficha compartida `PadronCheck` con los cuatro resultados (verificado, sin monotributo, incompleta, pendiente) y reintento, alta por WhatsApp que consulta ARCA y pide la fecha de inicio (solo el día si ARCA da el mes), pedido del día antes de emitir, tarjeta "Situación en ARCA" en la ficha del estudio y en Categoría y límites, "Actualizar / Reintentar en ARCA" en el bot. Detalle y trámite en `docs/arca-integracion.md`.
- **Hablado de verdad con ARCA (homologación):** padrón `dummy` OK; `getPersona_v2` responde "Token malformado" a un token falso (formato correcto); WSAA responde `cms.cert.untrusted` a un certificado autofirmado (firma y envío correctos).
- **Bloqueado:** la consulta autenticada necesita el certificado de homologación de WSASS y la autorización a `ws_sr_constancia_inscripcion` (trámite con clave fiscal; pasos en `docs/arca-integracion.md`).
- **Pruebas:** typecheck OK; `npm run verify` 142/142 (A1–A4 nuevas, con padrón simulado) + `tests/arca.ts` 8/8 (con ejemplos del manual y firma real con openssl); `next build` OK en carpeta aparte. **No corridas:** pruebas de navegador (`npm run test:e2e`) y prueba desde un celular real.
- **Siguiente:** entregas 2 a 6 del feedback (activación por correo, Mi resumen, Documentos, Mi estudio, WSFEv1).

## UX parte 1: menú agrupado y entrada del estudio ✅ (19/11/2026, rama `feat/piloto-vps`, sin commitear)

- **Menú** (`src/components/AppNav.tsx`): grupos por tarea ("Mi monotributo", "Con mi estudio", "Mi cuenta"; para el estudio "Clientes", "Configuración del estudio", "Mi cuenta") con una línea que explica cada sección. El celular usa el mismo menú, en una columna. El simulador del bot queda en su propio grupo "Demo".
- **Contadores** calculados en el servidor (`layout.tsx`): solicitudes que esperan respuesta del cliente (`countWaitingForClient`); para el estudio, solicitudes sin asignar y pedidos de acceso pendientes. El botón "Menú" del celular muestra el total.
- **El estudio entra a "Hoy en el estudio"** (`/admin`): al ingresar, desde `/` y con el logo. `/dashboard` sin `?c=` lo lleva ahí. Las pantallas del cliente salen de su menú y se abren desde la tabla ("Tablero") o la ficha.
- **Nombres**: Movimientos → Mis ingresos ("Ingresos" para el estudio), Backoffice → Hoy en el estudio, Accesos → Accesos y usuarios, títulos de Escalas y Planes iguales al menú. Facturación, Deudas, Solicitudes y Mi perfil no cambian porque los usan el bot y los correos (ver `decisiones.md`).
- **Textos**: Facturación vacía explica que lo cargado por el estudio está en Mis ingresos (y habla en tercera persona para el estudio); el registro ya no dice que el estudio valida siempre el CUIT.
- **Accesibilidad**: el nombre de cada enlace es solo el título (más pendientes); la descripción se anuncia aparte (`aria-describedby`).
- **Pruebas**: typecheck OK; `npm run verify` 138/138; navegador 28 OK y 1 omitida (la de Vercel), en una copia fuera de OneDrive. Nueva prueba "menú agrupado: el cliente ve sus secciones y el estudio entra a Hoy". Las pruebas que esperaban que el administrador entrara a `/dashboard` ahora aceptan `/admin`.
- **Capturas** en `docs/ux/parte1/` (tomadas antes de acortar tres descripciones del menú).
- **Pendiente**: partes 2 a 5 de `docs/propuesta-ux.md`. Sin probar en modo PILOTO ni compilado para producción.

## Propuesta de UX: análisis y reorganización 📝 (19/11/2026, rama `feat/piloto-vps`)

- **Documento:** `docs/propuesta-ux.md`, con capturas de antes (`docs/ux/antes/`) y bocetos del después (`docs/ux/despues/`, fuente editable en `docs/ux/bocetos.html`).
- **Cómo se hizo:** recorrido de todas las pantallas con la demo local (servidor de prueba en el puerto 3100 con `e2e.db`, en una copia fuera de OneDrive), como cliente A, cliente B y administrador, en 1440 px y 375 px.
- **Hallazgos principales:** Inicio no dice qué hacer (una consulta que espera respuesta no aparece si es de otro CUIT); límite superado sin botón para actuar; Movimientos y Facturación se contradicen; el administrador entra al tablero de un cliente; menú plano de 10 a 13 ítems; en celular lo importante está a 3 pantallas.
- **Propuesta:** menú agrupado por tarea con descripciones, Inicio "Para hacer ahora", "Hoy" para el estudio, patrón común de pantalla, ficha del contribuyente con pestañas, Accesos dividido. Sin cambios de reglas de negocio ni de cálculos.
- **Aprobada** por el usuario; se implementa en 5 partes (sección 8 del documento). Parte 1 hecha (arriba).

## Ingreso con CUIT o DNI, confirmación por WhatsApp, correo real y planes ✅ (19/11/2026, rama `feat/piloto-vps`)

- **Correo real por SMTP** (`src/providers/mail.ts`, `nodemailer` 10.3.1): con `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` y `MAIL_FROM` los correos salen de verdad, y siempre queda la copia en la base. Si el envío falla, queda en el registro y no corta el flujo. **En el VPS todavía no se cargaron las variables.**
- **Confirmar la cuenta:**
  - Al ingresar sin cuenta confirmada, la web muestra un código de 6 dígitos y el botón "Abrir WhatsApp con el código" (si está `WHATSAPP_PUBLIC_NUMBER`).
  - Al mandarlo desde el celular, el número queda vinculado y ya se puede ingresar.
  - Después, un aviso arriba pide confirmar el correo, con botón "Reenviar el correo".
- **Ingreso con correo, CUIT o DNI:** por CUIT o DNI solo cuentan los clientes con acceso aprobado. Si hay varias cuentas, entra la que tiene esa contraseña.
- **Planes de suscripción:**
  - En **Planes**, el estudio arma planes con módulos (Movimientos, Categoría, Deudas, Facturación, Documentos, Solicitudes, Asistente de WhatsApp), con uno por defecto. En **Accesos → Usuarios** asigna uno a cada cliente.
  - El cliente ve su plan en **Mi plan**.
  - Se controla en el servidor: el menú oculta lo no incluido, las pantallas mandan a "Mi plan", las acciones devuelven error, y el bot oculta opciones o avisa que el asistente no está incluido.
  - Sin planes cargados, todos ven todo. En la demo hay "Completo" (por defecto) y "Básico".
- **Pruebas:**
  - `npm run verify`: 138/138.
  - Navegador: 27 OK y 1 omitida (la de Vercel). Se corrió en una copia fuera de OneDrive, porque en la carpeta de OneDrive el servidor de prueba falla al compilar ("Unexpected end of JSON input"), también en pantallas que no cambiaron.
  - Ensayo del piloto: 15/15. Compilación en PILOTO: OK.
  - A mano, en modo PILOTO: registro → código en el ingreso con el enlace a WhatsApp → plan "Básico" creado y asignado → el cliente no ve Deudas ni Facturación y `/facturas` lo manda a "Mi plan".
  - Sin probar contra Meta real: el envío del código desde un celular de verdad. Probado con el bot de pruebas.
- **Pendiente:** Inicio todavía muestra el resumen completo aunque el plan no incluya un módulo.

## Correos que no llegan: salida mientras no hay envío real ✅ (19/11/2026, rama `feat/piloto-vps`)

- **Situación real:** no hay proveedor de correo. Los correos (confirmación, recuperación, avisos) quedan en la base (`OutboxEmail`) y no salen. Quien se registraba por la web quedaba trabado porque sin confirmar el correo no podía ingresar.
- **Arreglo:**
  - **Accesos → "Confirmar correo"**: el estudio confirma el correo de un usuario a mano (`adminConfirmEmail`), con auditoría `EMAIL_CONFIRMED_BY_ADMIN`. "Blanquear clave" sigue disponible.
  - **Textos honestos** (`src/lib/mail-status.ts`): en el registro, el ingreso y la recuperación ya no se dice "te enviamos un enlace" cuando no sale nada: se indica pedirle al estudio que confirme el correo, o registrarse por WhatsApp (no necesita confirmar correo).
  - Logo claro con fondo transparente.
- **Pruebas:** `npm run verify` 131/131; ensayo del piloto 15/15; compilación en PILOTO; en el navegador (servidor local en PILOTO): registro web → ingreso bloqueado con el texto nuevo → el administrador confirma en Accesos → la persona ingresa al inicio.
- **Pendiente:** proveedor de correo real (a elegir con el usuario).

## Marca ContadorIA y modo PILOTO ✅ (rama `feat/piloto-vps`)

- **Marca:** el nombre visible pasa a **ContadorIA** (web, pestañas, correos). La marca provisoria dice "CIA" hasta tener el logo; los prompts de logos y banners están en `docs/marca-prompts.md`. Los nombres internos (servicio, cookies, carpetas) no cambian.
- **`APP_MODE=PILOTO`** (por defecto en `scripts/server-start.mjs` y en el entorno de ejemplo del VPS):
  - sin banner de demo, sin usuarios de ejemplo, sin `/dev/correos` y sin simulador;
  - la facturación sigue simulada (no hay conexión con ARCA) y cada pantalla y el bot lo dicen ("sin CAE y sin validez fiscal"), sin la palabra DEMO;
  - las facturas simuladas **no suman** como ingresos (en DEMO sí);
  - se quitó "Modo de trabajo: DEMO" de la factura;
  - el administrador sin clientes ve un mensaje para el estudio y no "Asociá tu CUIT".
- **Pruebas:** `npm run verify` 130/130; navegador 27/27 (DEMO); ensayo del piloto 15/15 (PILOTO); vista de la pantalla de ingreso y de Facturación en PILOTO.

## Piloto en VPS: preparación ✅ (rama `feat/piloto-vps`, sin publicar; la demo de Vercel sigue en `main`)

- **Repositorio base**: este (`SantiagoB88/contadorIA`). `Mateobonacalza/ContadorSmart` es otro proyecto: bot Express con datos simulados, sin dashboard ni historia en común.
- **Lo que usa la app**:
  - Autenticación propia: bcrypt y sesiones en la base, con cookie que el navegador no puede leer. En Vercel, sesión firmada.
  - SQLite con Prisma (`db push`, sin historial de migraciones) y archivos en disco.
  - WhatsApp Cloud API de Meta, con webhook verificado y firmado.
- **Recorrido de la constancia**: Documentos → Solicitar un documento → Constancia inscripción → Pedir documento → `createRequest` (canal WHATSAPP, una sola por evento) → Bandeja del estudio → respuesta con adjunto.
- **Nuevo**:
  - **El PDF del contador llega al chat** (`sendDocument` en `src/providers/messaging.ts`, `notifyRequestReply` con los adjuntos públicos): se sube a Meta y se manda como documento. Queda como aviso con su resultado real. Una nota interna no se manda. El simulador muestra el archivo con enlace.
  - **Herramientas de demo cerradas en un servidor propio** (`src/lib/demo-tools.ts`): sin usuarios de ejemplo en Ingresar y `/dev/correos` solo para administradores. Siguen abiertas en Vercel, en la compu y en las pruebas.
  - **Arranque para el VPS** (`scripts/server-start.mjs`): datos en `/var/lib/contadorsmart` y base nueva con solo el estudio y su administrador (`prisma/seed-piloto.ts`, sin contraseñas de ejemplo).
  - **Servicio, HTTPS y guía**: `deploy/contadorsmart.service` (systemd), `deploy/Caddyfile` (HTTPS) y `docs/despliegue-hostinger.md` (comandos NOTEBOOK / VPS con el resultado esperado).
  - **Lista de documentos del bot** con títulos de hasta 24 caracteres: antes WhatsApp los cortaba ("Constancia de inscripci…").
  - **Correo confirmado** pasa a opcional si el WhatsApp está vinculado (se puede entrar igual).
  - **Celulares argentinos**: `WHATSAPP_AR_SIN_9=1` opcional, por si Meta rechaza el 549 con el número de prueba (error 131030). No probado contra Meta.
- **Pruebas ejecutadas**:
  - `npm run verify` 130/130. Nuevas P1–P2: constancia → una solicitud del cliente correcto → el PDF sale al mismo número; una nota interna no se manda; un canal sin archivos queda pendiente.
  - Navegador 27/27.
  - `npm run ensayo:piloto` 14/14. Usa el mismo arranque que el VPS, con un WhatsApp y una API de Meta de prueba: seguridad del servidor, alta, constancia, una sola solicitud asociada, PDF subido y enviado al chat, y reinicio con datos y vínculo intactos.
- **Desplegado en el VPS (19/11/2026)**: https://contadoria.co (y www), con Node 22, systemd y Caddy con certificado de Let's Encrypt. Datos en `/var/lib/contadorsmart` y secretos en `/etc/contadorsmart/contadorsmart.env` (600).
  - Comprobado desde fuera del VPS:
    - el ingreso responde 200 por HTTPS y `http://` redirige a `https://`;
    - Ingresar no muestra usuarios de ejemplo;
    - `/dev/correos` pide iniciar sesión y `/dev/whatsapp` da 404;
    - el webhook rechaza un token incorrecto (403).
  - El usuario entró a la Bandeja y vio la solicitud de prueba después de reiniciar el servicio.
- **WhatsApp real conectado (19/11/2026)**:
  - Meta entrega los mensajes al webhook y el bot los procesa.
  - Las respuestas fallaban con 131030: con el número de prueba, Meta solo acepta el celular argentino como 54 + 11 + 15 + número (comprobado con `scripts/diagnostico-whatsapp.mjs`).
  - El transporte ahora prueba 549…, 54… y 54 11 15… y recuerda el formato que acepta Meta (`recipientCandidates` en `src/providers/messaging.ts`). Probado con una API de Meta de prueba.
- **No probado**: el envío real del PDF a Meta.

## Demo de Vercel: todo lo que se crea se ve en todas las copias ✅ (rama `feat/whatsapp-bot`)

- **Problema reportado**: en la demo publicada, las solicitudes creadas (desde la web o desde el simulador) no aparecían en la Bandeja del estudio ni en "Mis solicitudes" del cliente. Además, las mejoras del testing no estaban publicadas en `main`.
- **Causa**:
  - Vercel reparte los pedidos entre copias del servidor y cada copia tiene su propia base temporal.
  - Ya viajaban en el navegador las cuentas (`demo-accounts.ts`) y la conversación del simulador (`simulator-backup.ts`). Todo lo demás quedaba en la copia que lo creó.
- **Cambio** (`src/lib/demo-journal.ts`):
  - El navegador lleva, cifrado (AES-GCM, clave derivada del secreto de la demo), en cookies de hasta ~9 KB, todo lo creado o cambiado en la demo después de armar la base (marca `demo-built-at`):
    - usuarios, contribuyentes, accesos y pedidos de acceso;
    - solicitudes y mensajes, facturas con ítems, intentos y numeración, y receptores;
    - documentos (los datos, no el archivo), vencimientos, pagos, revisión de deudas, cobertura, escalas, categorías y preferencias;
    - WhatsApp vinculado, archivos del bot y avisos del estudio al chat.
  - Cada página reconstruye lo que falta en su copia. Cada acción, envuelta con `demoAction` (las 50 Server Actions), reconstruye antes y guarda al terminar.
  - Gana lo más nuevo; los borrados viajan como borrados.
  - Si una fila choca con otra igual creada en otra copia, se usa la de la copia y se redirigen las referencias.
  - Fuera de la demo de Vercel no hace nada.
- **Adjuntos del chat**: el archivo mandado por el simulador viaja con la conversación (hasta 2 MB) hasta que se confirma la solicitud o el pago.
- **Otras correcciones**:
  - dos pedidos reconstruyendo la misma cuenta a la vez ya no cortan la reconstrucción;
  - un enlace de recuperación usado deja de servir en todas las copias.
- **Límite que sigue**: los archivos de documentos quedan en la copia que los recibió. La descarga desde otra copia avisa que se vuelva a intentar.
- **Pruebas ejecutadas**:
  - Simulación de Vercel con dos copias y **cada pedido a una copia al azar** (el peor caso), con reinicios en el medio: 21/21 en dos corridas seguidas. La prueba de "Restablecer demo" no aplica online. Incluye:
    - solicitudes cliente → estudio → cliente;
    - alta por chat con solicitud con adjunto y respuesta del estudio;
    - facturas, pagos, documentos y escalas;
    - pedido de ayuda.
  - Compu: `npm run verify` 128/128; navegador sobre versión compilada, 27/27.
  - Las pruebas ahora cambian de cuenta sin borrar las cookies de la demo, como una persona.

## Mejoras del primer testing con usuarios ✅ (rama `feat/whatsapp-bot`, sin publicar)

Pedido: feedback de transcripciones de WhatsApp (Rodrigo y tester). Detalle de cada punto, decisiones y pendientes abajo.

- **1. Alta sin "¿Desde cuándo facturás?"**
  - El bot ya no la pregunta.
  - La asociación web la deja opcional.
  - `Taxpayer.startDate` y `AccessRequest.declaredStartDate` ahora aceptan vacío (esquema `mejoras-testing-1`). Los datos existentes se conservan.
  - Sin la fecha no se inventa ninguna:
    - la cobertura exige el período completo;
    - el cálculo del límite avisa que es orientativo;
    - la categoría orientativa no se sugiere;
    - el PDF dice "sin informar".
  - Se pide donde hace falta, al **emitir**, porque va impresa en la factura:
    - la web explica el bloqueo;
    - el bot la pide ahí mismo y vuelve al resumen para confirmar de nuevo.
  - Se carga desde el panel: el cliente si falta, el estudio en la ficha del contribuyente. Queda en la auditoría (`src/modules/taxpayers/start-date.ts`).
  - Una alta empezada antes del cambio que quedó en ese paso sigue sin trabarse: si la persona escribe la fecha, se conserva.
- **2. Receptores**
  - Orden nuevo en el bot: CUIT → validación → datos fiscales → "¿Cómo lo guardamos?" (con la razón social, con otro nombre o solo esta vez) → confirmación.
  - Para consumidor final hay un camino "Sin CUIT" (DNI o sin identificar).
  - **Alias** separado de la razón social (`InvoiceRecipient.alias`): en la lista se ve "Alias (Razón social)" y en la factura va la razón social.
  - Mismo CUIT o DNI ya guardado: se ofrece reutilizarlo; en la web se reutiliza solo.
  - Web: primero el documento, después razón social y condición, y al final el nombre para guardarlo.
  - Consulta de razón social: conector `src/providers/padron.ts`. **No hay integración con ARCA**: responde "no disponible" y se pide a mano, aclarando que validar el formato no confirma la inscripción. Probado con dobles (encontrado y falla).
- **3. Acceso web y configuración**
  - "Tu configuración" en Mi perfil y "Mi configuración" en el bot, con el mismo estado real y el **próximo paso**:
    - contraseña propia;
    - correo;
    - WhatsApp;
    - acceso al CUIT;
    - fecha de inicio;
    - ARCA "todavía no disponible".
  - "Necesito ayuda / Solicitar una llamada" (Mi cuenta, alta pendiente y final del alta en el bot; Mi perfil en la web):
    - usa las solicitudes con el tema nuevo `AYUDA`;
    - una sola abierta por persona, aunque haya doble clic simultáneo;
    - el estudio la ve en la Bandeja;
    - no promete horario ni guarda contraseñas.
  - El final del alta por chat indica el próximo paso.
  - Se corrigió un texto que ya no era cierto ("el estudio verifica que el CUIT sea tuyo antes de mostrarte información").
  - Detalle y decisiones pendientes de la etapa fiscal: `docs/arca-integracion.md`.
- **4. Mi resumen**: se quitó "Consultar al estudio" de ese recorrido. Sigue en el menú principal ("Hablar con el estudio").
- **5. "Margen"**: reemplazado en el bot y en la web por un texto común (`src/modules/dashboard/limit-text.ts`):
  - por debajo: "Podés facturar $X más antes de alcanzar el límite de tu categoría C";
  - en el límite: "Llegaste justo al límite";
  - por encima: "Superaste el límite por $X", nunca un importe negativo;
  - indica el período (últimos 12 meses), el límite de la categoría y el máximo del régimen.

  Fórmula y reglas sin cambios.
- **6. Facturación recurrente**: propuesta con diseño y preguntas en `docs/propuesta-facturacion-recurrente.md`. No implementada: no hay programador de tareas.
- **7. Ingresos Brutos**: no hay soporte en el código; alcance y definiciones en `docs/propuesta-ingresos-brutos.md`.
- **Pruebas ejecutadas**:
  - `npm run verify` 128/128. Nuevas M1–M10:
    - alta vieja que sigue;
    - asociación sin fecha;
    - cálculos sin fecha;
    - carga y corrección de la fecha;
    - emisión que la pide;
    - receptor con alias y sin duplicados;
    - padrón con dobles;
    - Mi resumen;
    - texto del límite debajo, en el límite y encima;
    - configuración y ayuda sin duplicados.
  - Navegador, versión compilada en la compu: 27/27 más 1 omitida, la de reinicios de Vercel, que necesita el simulador de copias y no se volvió a correr. Nuevas:
    - fecha de inicio en el panel;
    - configuración;
    - pedido de ayuda visible para el estudio;
    - receptor en la web con alias y sin duplicar.
- **Hallazgo**: `src/app/(app)/loading.tsx` es un archivo local sin commitear, no es de esta entrega. Con él, la navegación del tablero a Movimientos no terminaba en la versión compilada (falló "cada total del tablero coincide con sus movimientos"). Sin él, pasa. Se dejó el archivo como estaba y no se incluyó.
- **Pendiente con validación externa**: WhatsApp real, correo real, ARCA (padrón y emisión).



## Entrega 1 — Login y primer tablero ✅

- Login / logout con sesiones en base y cookie HttpOnly. Límite de 5 intentos fallidos cada 10 minutos (en memoria).
- Permisos desde la sesión; un ID manipulado en la URL muestra "No tenés acceso".
- Tablero con 4 períodos, gráfico de 12 meses, margen y alertas, cobertura de datos.
- Movimientos con filtro de fechas; backoffice con carga manual, categoría, cobertura y auditoría.

## Entrega 2 — Alta y administración de accesos ✅

- **Registro** (nombre, correo, teléfono, contraseña). Si el correo ya existe, la pantalla responde igual y al dueño del correo le llega un aviso.
- **Verificación de correo** con enlace de un solo uso (24 h), que se confirma con un botón. Sin verificar no se puede ingresar, y al intentarlo se reenvía el enlace.
- **Recuperación de contraseña** con enlace de un solo uso (1 h). La respuesta es la misma exista o no el correo. Al cambiarla se cierran todas las sesiones.
- **Correo local**: `LocalMailProvider` guarda los correos en la base y se leen en `/dev/correos` (solo en DEMO).
- **Asociación por CUIT**: el cliente declara CUIT, nombre, actividad, categoría e inicio. Se valida el dígito verificador. Queda PENDIENTE y no da acceso ni revela si el CUIT existe.
- **Backoffice → Accesos**:
  - aprobar, que usa el contribuyente existente o lo crea;
  - rechazar con motivo, que ve el cliente;
  - revocar accesos con motivo;
  - suspender y reactivar usuarios (al suspender se cierran sus sesiones).
  Todo queda en la auditoría.
- **Mi perfil**: datos personales, cambio de contraseña, contribuyentes habilitados, estado de solicitudes y aviso de que no se pide ni guarda la clave fiscal, con enlace a Categoría y límites (la situación en ARCA).
- **Actualización de bases existentes**: `prisma/upgrade.ts` corre en `npm run dev` y deja a los usuarios previos como verificados. También convierte los accesos pendientes en solicitudes y corrige los CUIT de demo para que tengan dígito válido. Se aplica una sola vez.

## Entrega 3 — Facturador en modo demo ✅

- **Facturación** (`/facturas`): listado con búsqueda, filtros por estado y fechas, paginación y orden estable.
- **Nueva factura**: Factura C del monotributista.
  - Receptor guardado o nuevo (CUIT, DNI o sin identificar, con su condición frente al IVA). Se puede guardar para la próxima.
  - Conceptos con cantidad (hasta 3 decimales) y precio. El total que vale lo calcula el servidor; el del formulario es solo una vista previa.
  - Fecha hasta 10 días anterior a hoy, nunca futura.
- **Borrador → revisión → emisión simulada**:
  - Antes de confirmar se muestra el modo de trabajo.
  - El borrador se puede editar o eliminar. Una factura emitida no.
  - Se puede simular un rechazo, que no suma ni consume número.
  - Desde cualquier factura se puede "crear borrador a partir de esta".
- **Idempotencia**:
  - La clave única por estudio, contribuyente, ambiente y operación se guarda junto con un hash del pedido.
  - El intento queda registrado antes de llamar al proveedor.
  - Misma clave con el mismo pedido devuelve el mismo resultado; con otro pedido da conflicto.
  - Un intento trabado más de 2 minutos se reconcilia solo.
- **Numeración interna** por contribuyente, ambiente, punto de venta y tipo (`C 00001-00000001`), sin CAE.
- **PDF** (`/facturas/[id]/pdf`):
  - Marca de agua y leyendas "SIMULACIÓN SIN VALIDEZ FISCAL", sin CAE ni QR.
  - Se autoriza en cada descarga: si se revoca el acceso, la URL deja de funcionar.
- **Proveedor**: `SimulatedInvoiceProvider` detrás de `InvoiceProvider`. En otro modo falla de forma visible, nunca cae en silencio a la simulación.
- **Tablero**: las facturas simuladas suman en los indicadores de la demo (ambiente DEMO), y hay un botón "Nueva factura".

## Entrega 4 — Categorías, escalas, deudas y vencimientos ✅

- **Escalas** (Backoffice → Escalas):
  - versiones por estudio con nombre, fuente, estado (ficticia o validada) y vigencia;
  - las vigencias no se superponen; una versión nueva cierra sola la vigente abierta;
  - editar exige motivo y queda en la auditoría.
- **Categoría registrada con historial**: el estudio la registra con fecha "rige desde" y motivo. Cada fecha de corte usa la categoría y la escala de su momento. El sistema nunca la cambia solo.
- **Detalle de categoría** (`/dashboard/categoria`):
  - categoría registrada;
  - categoría orientativa por ingresos, que no se sugiere si falta historial, la actividad es reciente o no hay escala;
  - la cuenta del margen y el consumo paso a paso;
  - la escala aplicada con su fuente.
- **Margen**: muestra el período de referencia. El exceso sobre el límite se ve con su valor real.
- **Deudas y vencimientos**:
  - el estudio carga concepto, período, vencimiento e importe opcional;
  - estados: pendiente, pago informado, pago verificado con evidencia, o anulada;
  - registra a qué fecha revisó la deuda.
- **Estados de deuda**:
  - "No disponible", si no hay datos;
  - "Pendiente de revisión";
  - "Deuda informada";
  - "Sin deuda informada al…", solo con una revisión.
  "Vencida" se deriva de la fecha. Los vencimientos próximos no suman como deuda. No incluye intereses.
- **Tablero**:
  - tarjetas de deudas y próximos vencimientos;
  - enlace al detalle de categoría;
  - la categoría a la fecha de corte.
- **Movimientos**: avisa si el rango tiene datos incompletos y aclara que el total coincide con el del tablero.
- **Backoffice**: columna de estado de deuda por contribuyente.
- **Actualización de bases existentes**: `prisma/upgrade.ts` asigna la escala existente a cada estudio y crea el historial de categorías. Probado sobre una copia de `dev.db`: conserva las 201 facturas y se aplica una sola vez.

## Entrega 5 — Operación del estudio ✅

- **Solicitudes** (cliente, `/solicitudes`):
  - crear con contribuyente, tema, asunto, mensaje y hasta 3 adjuntos;
  - historial con filtros "En curso", "Resueltas" y "Todas";
  - conversación con la respuesta y el estado del estudio. Si el cliente responde a una solicitud que esperaba su respuesta o estaba resuelta, vuelve a "En curso".
- **Bandeja del estudio** (`/admin/solicitudes`):
  - filtros por estado (nueva, en curso, esperando al cliente, resuelta) y por asignación (todas, mías, sin asignar);
  - conteos en el título y en el resumen del backoffice, con enlace al listado filtrado.
- **Detalle de una solicitud para el estudio**:
  - asignar a una persona del estudio, cambiar el estado y la prioridad;
  - responder al cliente o escribir una **nota interna** con adjuntos internos;
  - la primera respuesta pública toma la solicitud si nadie la tenía.
  Todo queda en la auditoría.
- **Notas internas**: se filtran en la consulta del servidor, así que nunca llegan a una pantalla, respuesta o correo del cliente. Sus adjuntos son internos y no se pueden compartir.
- **Avisos por correo** (bandeja local): llegan al estudio cuando hay una solicitud o un mensaje nuevo, y al cliente cuando el estudio responde o resuelve. No incluyen el texto de los mensajes, solo el enlace.
- **Documentos**:
  - el estudio sube archivos en la ficha del contribuyente con categoría, nota y visibilidad ("lo ve el cliente" o "solo el estudio"), y puede compartirlos o dejar de compartirlos;
  - `/documentos` lista con filtros por contribuyente, categoría y nombre;
  - el cliente ve solo lo compartido y los adjuntos públicos de sus solicitudes.
- **Archivos**:
  - solo PDF, PNG o JPG, de hasta 10 MB y hasta 3 por envío;
  - se valida la extensión, el tipo declarado y el contenido real (firma), así que no se acepta un HTML renombrado;
  - se guardan en `storage/`, fuera de `public/`, con un nombre aleatorio y un hash SHA-256.
- **Descarga** (`/documentos/[id]/descargar`):
  - se autoriza en cada pedido con los permisos actuales;
  - verifica el hash;
  - responde con `attachment`, `nosniff`, `no-store` y una CSP restrictiva;
  - nunca expone la ruta física.
- **Informar pago**: desde Deudas, el cliente adjunta el comprobante de una cuota pendiente.
  - El vencimiento pasa a "pago informado" con un cambio condicionado, así que no se informa dos veces.
  - Se crea una solicitud "Pago informado" vinculada.
  - El estudio la verifica como antes.
- **Canal**: las solicitudes y los mensajes guardan `channel` (hoy siempre WEB). Los servicios de `src/modules/requests` no dependen de Next, así que un canal futuro podría reutilizarlos. WhatsApp no está construido.
- **Tablero**: tarjeta de solicitudes recientes del contribuyente.
- **Datos de demo**:
  - usuaria `contadora@contadorsmart.local`;
  - tres solicitudes: Ana resuelta con la constancia, Martín esperando al cliente con una nota interna, Bruno nueva sin asignar y con prioridad alta;
  - un documento interno de Martín y el detalle de deuda de Bruno.
- **Actualización de bases existentes**: solo se agregan tablas nuevas. Probado sobre una copia de `dev.db`: conserva las 201 facturas.

## Revisión visual y pruebas de punta a punta ✅

**Pruebas nuevas** (`npm run test:e2e`, Playwright con el Edge instalado):
- 17 recorridos en el navegador sobre una copia aparte (puerto 3100, base `prisma/e2e.db` nueva en cada arranque).
- Recorridos de uso:
  - ingreso, error de contraseña, cierre de sesión y menú del celular;
  - registro, confirmación de correo, asociación por CUIT, aprobación, revocación y suspensión;
  - recuperación de contraseña (con enlace de un solo uso) y perfil;
  - facturador: error de validación, borrador, emisión, PDF, rechazo, duplicado y borrado;
  - solicitudes: cliente → estudio (asignación, nota interna, respuesta) → cliente, sin que la nota interna aparezca en ninguna pantalla del cliente;
  - informar un pago con comprobante;
  - documentos: HTML disfrazado rechazado, interno invisible para el cliente, compartir y descargar con las cabeceras correctas;
  - vencimientos y verificación de pagos, categoría y escalas;
  - acceso cruzado por URL;
  - conciliación tablero ↔ movimientos.
- Revisión visual de 29 pantallas en celular (390 px), tablet (768 px) y escritorio (1440 px): sin scroll horizontal, sin errores de consola ni de Next, con captura de cada una.

**Errores encontrados y corregidos**:
- **Formularios**: después de enviar, React los vaciaba y los desarmaba.
  - En una solicitud, tras guardar una nota interna se veía marcada "Respuesta al cliente" pero el botón decía "nota interna": lo marcado podía no coincidir con lo que se enviaba.
  - En la gestión de solicitudes, después de asignar volvía a mostrar "Sin asignar".
  - En Nueva factura, un error de validación desmarcaba "Uno nuevo".
  - Corrección: todos los formularios usan `ActionForm`, que envía exactamente lo que se ve y solo vacía los de alta después de guardar.
- **Adjuntos**: con el nuevo envío, una respuesta sin adjunto mandaba un "archivo vacío" que el servidor rechazaba. Corregido en los dos lados.
- **Escalas**: una versión con fecha de fin superpuesta cerraba la vigente y dejaba días sin escala después de esa fecha. Ahora se rechaza y explica cómo hacerlo; está cubierto en `npm run verify`.
- **Celular**: todas las pantallas con tablas se podían desplazar 400 px de costado, por un texto oculto para lectores de pantalla.
- **Facturador**: diferencia de HTML entre servidor y navegador en Nueva factura (aviso de hidratación en consola).
- **Accesos**: al aprobar, rechazar o revocar no había confirmación visible. Ahora hay un aviso.
- **Base desactualizada**: en lugar del error técnico de Prisma, se muestra "Falta reiniciar la aplicación" con los pasos.

**Mejoras de diseño**:
- En celular y tablet, botón "Menú" con todas las secciones y el cierre de sesión, en lugar de una fila cortada.
- La barra lateral queda fija desde 1024 px.
- En celular, Deudas, Movimientos, Facturación, Documentos y Bandeja se ven como tarjetas, con el estado, "Informar pago" y "Descargar" a la vista.
- El gráfico mensual muestra los 12 meses en el celular.
- Selector de archivos en español que muestra lo elegido.
- Actividad reciente en español, sin códigos como `LOGIN`.
- Tarjeta propia de "Con deuda informada".
- "Pago informado" muestra el mes como "octubre 2026".

## Demo en Vercel ✅

- Sin servicios externos: al compilar en Vercel se arma `prisma/demo.db` con los datos de ejemplo y `demo-storage/` con sus PDF (`scripts/vercel-prepare.mjs`). Al arrancar se copian a la carpeta temporal (`src/lib/vercel-demo.ts`). En la compu no cambia nada.
- Límite de adjuntos en Vercel: 4 MB en total por envío. En la compu sigue en 10 MB por archivo.
- Aviso en la franja DEMO: "Los cambios se borran cada tanto y vuelven los datos de ejemplo".
- Probado con una simulación de Vercel en la compu: compilación con `VERCEL=1`, sin `DATABASE_URL` y servidor de producción. Pasan **18/18** pruebas de navegador.
- **Errores encontrados al probar la versión compilada** (no aparecían en modo desarrollo):
  - Con `loading.tsx`, después de guardar un formulario la pantalla quedaba en "Guardando…" para siempre. Se quitó `loading.tsx`: al cambiar de pantalla queda visible la anterior hasta que carga la nueva.
  - Distintas partes del servidor podían usar distinta carpeta de archivos. Ahora la decisión se comparte y hay una sola conexión a la base.
  - Si alguien tocaba "Ingresar" antes de que cargara la página, el navegador mandaba los datos en la URL (contraseña incluida). Ahora los formularios siempre van por POST y no ejecutan nada hasta que la página cargó.
- No probado: un deploy real en Vercel (lo hace el usuario).

## Sesión en Vercel y paleta nueva ✅

- **Sesión en Vercel**: cada parte de la app puede correr en una instancia distinta con su propia copia de la base, y la sesión guardada en una no existía en la otra: al cambiar de módulo pedía ingresar de nuevo.
  - Ahora, solo en la demo de Vercel, la sesión va firmada en la cookie (`src/lib/signed-session.ts`) y cualquier instancia la valida.
  - El secreto de la firma se genera en cada deploy y queda dentro de la base de demo. Dura 7 días.
  - Si el usuario se suspende o cambia la contraseña, deja de valer.
  - Probado reiniciando el servidor de la simulación con una copia nueva de la base: la sesión sigue.
  - En la compu no cambia nada: las sesiones siguen en la base.
- **Paleta "azul profundo + turquesa"**:
  - azul profundo `#112D4E` para marca, títulos y barra lateral;
  - azul `#2457D6` para acciones;
  - turquesa `#20C4B6` para acento, logo y gráfico;
  - menta `#E1F5F2` para resaltados.
  - Logo nuevo "CS" con la S turquesa.
- **Login**: los usuarios de demo se ven en lista, sin cortes de palabras en el celular.
- **Pendiente en Vercel**: lo que se guarda en una instancia no se ve en otra. Si Vercel atiende con más de una instancia, un cambio hecho en un módulo puede no aparecer en otro. Para que los datos sean compartidos hace falta una base real (entrega 6).

## Bot de WhatsApp integrado a la web ✅ (rama `feat/whatsapp-bot`)

- **Origen**: se revisó el bot de `Mateobonacalza/ContadorSmart` (copia en `externo/`, fuera de Git). No estaba conectado a nada y su "backend" inventaba los datos. Se reutilizaron la validación de firma y la experiencia del menú. Se descartaron el pedido de clave fiscal, los datos simulados y el archivo `clients.json`.
- **Arquitectura**: el bot vive en `src/modules/bot/`, separado en tres capas:
  - transporte: `providers/messaging.ts`, con Meta, simulador y "sin proveedor";
  - recepción: `inbound.ts`;
  - conversación: `engine.ts`.
  Usa los servicios de la web: tablero, deudas, solicitudes y accesos.
- **Tablas nuevas**:
  - `ChannelLink`: vínculo verificado;
  - `LinkCode`: códigos de un solo uso;
  - `BotConversation`: estado persistente;
  - `InboundEvent`: deduplicación y reintentos;
  - `OutboundMessage`: estado real de cada envío.
  Además, `IdempotencyKey` para idempotencia (una tabla nueva: la actualización de una base existente no pide confirmación; probado sobre una copia de `dev.db`, conserva las 201 facturas). `SCHEMA_VERSION = "whatsapp-1"`.
- **Alta y vinculación**:
  - enlace seguro a la web para crear la cuenta;
  - código de 6 dígitos desde Mi perfil, o enlace del bot confirmado en la web con la sesión iniciada;
  - vencimiento, un solo uso y bloqueo por intentos;
  - nunca se transfiere un número vinculado a otra cuenta.
- **Webhook** `/api/whatsapp/webhook`: verificación GET, firma `X-Hub-Signature-256` obligatoria, deduplicación por id de mensaje y estados de envío.
- **Simulador visual** `/dev/whatsapp`: solo local, con números ficticios, duplicados, envíos simultáneos, fallas y reintentos.
- **Web**:
  - Mi perfil → WhatsApp;
  - `/whatsapp/vincular`;
  - WhatsApp vinculado y desvincular en Accesos;
  - canal "WhatsApp" en la Bandeja;
  - "Avisos por WhatsApp" con el estado real de cada envío;
  - el login vuelve a la página de origen (solo rutas internas).
- **Pruebas ejecutadas**:
  - `npm run verify`: **102/102 OK**, con los 15 casos del bot;
  - `npm run test:e2e` contra la versión compilada: **22/22 OK**, con el recorrido completo en el simulador y el webhook firmado;
  - `npm run typecheck` OK y `npm run build` OK.
- **Validado solo con simulación**: la entrega real a un celular. El webhook se probó con pedidos firmados con el formato de Meta, no con Meta.
- **Bloqueado por credenciales**: la prueba con el número de prueba de Meta (ver `docs/whatsapp-prueba-real.md`).
- **No aplica todavía**: el caso "operador no asignado", porque no existe el rol operador (backlog). Se probó que otro estudio o un cliente no pueden desvincular ni ver vínculos ajenos.
- **Borrador de factura que aparecía, daba 404 y desaparecía**: no se reprodujo en la compu; el recorrido del facturador pasa en desarrollo y en la versión compilada. La explicación más probable es la demo de Vercel, donde el listado y el detalle pueden atenderlos instancias con bases distintas.

## Bot de WhatsApp con botones y listas ✅ (rama `feat/whatsapp-bot`, sin publicar)

Detalle completo, mapa, catálogo y guion de prueba: `docs/whatsapp-bot-interactivo.md`.

- **Experiencia**: el menú de texto se reemplazó por botones y listas reales de WhatsApp, con respaldo en texto numerado. Cubre:
  - entrada sin vincular, alta pendiente y suspendido;
  - menú completo: resumen por período, facturación guiada, categoría con simulación, deudas con pago informado, documentos, solicitudes, hablar con el estudio y Mi cuenta.
- **Seguridad de las opciones**:
  - ids internos validados contra el último mensaje (las opciones vencidas no ejecutan nada);
  - cada acción revalida permisos;
  - confirmación solo con botón, nunca con un "sí" escrito.
- **Operaciones**: usan los servicios de la web con claves de idempotencia del evento.
  - Factura guiada: `saveDraft` + `emitInvoice`, solo simulación.
  - Pago informado: `informPayment`.
  - Solicitudes y pedidos de documentos: `createRequest`.
  - Cerrar solicitud por el cliente: `closeByClient`.
- **Archivos por el bot**: tabla `BotUpload`, validados igual que en la web.
- **Avisos**: preferencias reales (`NotificationPreference`) solo para los dos avisos que existen.
- **Esquema** `whatsapp-3`:
  - `ServiceRequest.taxpayerId` opcional, para la consulta de alta sin contribuyente;
  - `OutboundMessage.payload`;
  - `InboundEvent.choiceId` / `uploadId` / `uploadError`;
  - `BotUpload`;
  - `NotificationPreference`.
  Probado sobre una copia de `dev.db`: sin avisos y conserva las 201 facturas.
- **Archivos del bot**: se borran a las 24 horas (la web guarda su propia copia) y el motivo de un rechazo se guarda con el mensaje.
- **Simulador**: botón **Reiniciar este número** para volver a empezar con un número ficticio.
- **Web**: número de solicitud visible (S-XXXXXX), el mismo en la Bandeja, el detalle, los avisos y el bot.
- **Pruebas**:
  - `npm run verify` **114/114 OK** (27 del bot);
  - en el navegador contra la versión compilada, **23/23 OK**, y las del bot 8 veces seguidas sobre la misma base;
  - `npm run typecheck` OK;
  - `next build` OK, en carpeta aparte.
- **No probado**: con WhatsApp real (Meta) ni en Vercel. En Vercel el bot no funciona sin una base compartida.

## Demo de Vercel resistente a reinicios y blanqueo de contraseña ✅ (rama `feat/whatsapp-bot`)

- **Problemas reportados en la demo publicada**:
  - al actualizar la página en medio del alta por el chat, se perdía la conversación;
  - con la cuenta nueva, al pasar a otro módulo pedía ingresar de nuevo y después decía "contraseña incorrecta";
  - el estudio no podía blanquearle la contraseña a un usuario.
- **Causas encontradas**:
  - Vercel recicla seguido las copias del servidor y cada copia nueva arranca con la base de ejemplo. La conversación del simulador vivía solo en la copia que la atendió.
  - El secreto que firma las sesiones y cifra las cuentas guardadas en el navegador cambiaba en cada publicación: al publicar, se perdían las sesiones y las cuentas creadas en la demo.
  - Una copia con datos viejos de la cuenta (por ejemplo, el correo sin confirmar) podía pisar lo más nuevo que guardaba el navegador. Lo encontró la prueba nueva de blanqueo con dos copias.
- **Cambios**:
  - **Conversación del simulador en el navegador** (`src/modules/bot/simulator-backup.ts`): cada acción devuelve la conversación cifrada (AES-GCM, atada al número). El navegador la guarda y la manda en la siguiente acción, y la copia que atiende la reconstruye si le falta. Una actualización automática vieja no pisa lo que trajo una acción. El aviso "se perdió parte de la conversación" aparece solo si de verdad vuelve más corta.
  - **Gana lo más nuevo**: `User.updatedAt` nuevo (esquema `whatsapp-6`). Lo que trae el navegador solo se aplica si es posterior a lo que tiene la copia; lo mismo para accesos (`updatedAt`), pedidos de acceso (fecha de revisión) y WhatsApp vinculado (no se revincula uno que la copia desvinculó después).
    - Cada pedido pone al día la copia con lo que guarda el navegador, así el estudio ve la cuenta como está.
    - Antes de guardar una cuenta en el navegador, la copia se pone al día.
  - **Secreto estable entre publicaciones**: `scripts/vercel-prepare.mjs` lo guarda en la caché de compilación de Vercel (`.next/cache`, privada) y lo reusa. Después de publicar, las cuentas creadas en la demo y sus sesiones siguen sirviendo. Los usuarios de ejemplo tienen que volver a ingresar, porque el seed los vuelve a crear.
  - **Blanquear clave** (Accesos → Usuarios): el administrador genera una contraseña temporal para un usuario de su estudio.
    - Se muestra una sola vez, con botón Copiar. Vence a las 72 horas y al entrar hay que elegir otra.
    - Cierra las sesiones e invalida los enlaces de recuperación pendientes.
    - Avisa por correo, sin la contraseña, y queda en la auditoría.
    - No se puede blanquear la propia ni la de un usuario suspendido.
- **Pruebas ejecutadas**:
  - `npm run verify` 118/118 (nueva: blanqueo por el estudio).
  - Versión compilada en la compu: 25/25 (nueva: el estudio blanquea la clave y el cliente entra con la temporal).
  - Simulación de Vercel con dos copias y reinicios (`tests/e2e/reinicios-vercel.spec.ts`, `E2E_REINICIOS=1`): 22/22 de la suite (el webhook y Restablecer demo no aplican ahí).
    - Incluye alta por el chat con reinicios de las dos copias en el medio y la página actualizada: la conversación sigue.
    - Después: ingreso con la temporal, cambio de contraseña, cinco módulos con un reinicio antes de cada uno sin que pida ingresar, e ingreso de nuevo con la contraseña elegida.
    - Con una publicación nueva simulada en el medio (base de ejemplo rearmada, mismo secreto): la sesión y la cuenta siguen.
  - `npm run test:e2e` en modo desarrollo falla en el recorrido del bot porque OneDrive toca archivos de `.next-e2e` y Next recarga la página sola. No es un error de la app; en la versión compilada pasa.
- **Límite que sigue**: lo que se carga después del alta (solicitudes, facturas, documentos, adjuntos del chat) vive en la copia que lo atendió y se pierde si Vercel la recicla. Para eso hace falta una base compartida.

## Acceso inmediato para clientes nuevos y cuentas de la demo en todas las copias de Vercel ✅ (rama `feat/whatsapp-bot`)

- **Problema reportado en la demo publicada**:
  - una cuenta creada desde el chat no podía ingresar ("datos incorrectos") o quedaba en un ida y vuelta infinito entre Ingresar y el panel;
  - además, tenía que esperar que el administrador la aprobara.
- **Causa**: en Vercel cada copia del servidor tiene su propia base de demo. Ingresar lo atendía una copia donde la cuenta no existía. Reproducido en la compu con dos servidores, cada uno con su base, y un proxy que reparte los pedidos (prueba que antes no se hacía).
- **Cambios**:
  - **Acceso inmediato**: si el CUIT no está cargado en el estudio, se crea el contribuyente (sin datos) y la persona entra directo a su panel.
    - El estudio recibe un correo "Cliente nuevo" y lo ve en Accesos → "Clientes nuevos (últimos 7 días)", donde puede revocar.
    - Si el CUIT ya es de otro cliente del estudio, sigue esperando la aprobación, para que nadie vea datos ajenos sabiendo un CUIT.
    - Vale para el chat y para la web.
  - **Cuentas de la demo en todas las copias** (`src/lib/demo-accounts.ts`, solo en la demo de Vercel):
    - al crear o cambiar una cuenta, el navegador guarda una copia cifrada (AES-GCM, clave derivada del secreto de la demo) con el usuario, la contraseña cifrada, los contribuyentes, los accesos, los pedidos, el WhatsApp vinculado, los enlaces pendientes y los últimos correos;
    - cualquier copia del servidor que no la tenga, o que tenga una contraseña anterior, la reconstruye antes de atender;
    - tolera copias con otros identificadores.
  - **Restablecer demo**: queda solo en la compu. En Vercel no se puede restablecer todas las copias a la vez, y hacerlo en una sola las desincronizaba.
  - **Restablecer contraseña**: al terminar lleva a Ingresar con el aviso "Listo, tu contraseña cambió".
- **Pruebas ejecutadas**:
  - `npm run verify` 117/117 (con acceso inmediato, aviso al estudio, CUIT ya registrado pendiente con aprobación y aviso).
  - En el navegador, versión compilada local: 24/24.
  - Simulación de Vercel con dos copias (Ingresar y Crear cuenta en una, el resto en otra): 20/20.
    - Incluye alta por chat → ingreso con contraseña temporal → panel → solicitud → Bandeja → respuesta, el registro web con confirmación de correo, recuperar contraseña y la asociación por CUIT.
    - Restablecer demo no se prueba ahí: en Vercel ya no existe.
- **Límite conocido**: si Vercel repartiera cada pedido de una misma conversación entre copias al azar, el chat se desordenaría (probado: falla). En lo que se vio en la demo publicada no pasa: el chat, el alta y la aprobación funcionaban en la misma copia. Si cambia de copia, el simulador muestra "La demo se reinició". La solución completa sigue siendo una base compartida.

## Ingreso con contraseña temporal y mensajes del CUIT ✅ (rama `feat/whatsapp-bot`)

- **Problema reportado en la demo publicada**: con el correo y la contraseña temporal del bot, el ingreso decía que los datos no eran correctos. Causas encontradas:
  - la contraseña tenía guiones (`Bv3X-PH3w-uc4K`) y con doble clic se copiaba solo el primer tramo;
  - "Entrar a la web" ofrecía generar otra contraseña, y eso invalidaba la anterior.

  En la demo publicada, las altas del bot se ven siempre en la misma instancia (`/dev/correos`), así que no se perdieron cuentas.
- **Cambios**:
  - contraseña temporal sin guiones (12 caracteres);
  - botón **Copiar contraseña** en el simulador;
  - el ingreso tolera espacios de más al pegar;
  - "Entrar a la web" primero recuerda el correo y el enlace, y genera otra contraseña solo con **Generar otra** y una confirmación.
- **CUIT**: no se consulta ningún padrón; se valida el prefijo (20, 23, 24, 27, 30, 33, 34) y el dígito verificador (módulo 11). Por eso un número inventado casi nunca pasa, aunque tenga 11 dígitos. Ahora el mensaje dice qué falla y qué último número correspondería (bot, web y facturador).
- **Pruebas**: `npm run verify` 116/116; simulación de Vercel 21/21. **No probado** en Vercel real hasta publicar.

## Alta por el chat y simulador pensado para clientes ✅ (rama `feat/whatsapp-bot`)

Revisión hecha recorriendo la demo como un cliente.

**Problemas encontrados:**
- **No se podía registrar.** El bot mandaba a crear la cuenta en la web, pero con la sesión del estudio abierta, Crear cuenta e Ingresar redirigían a la dashboard del estudio, que lista a todos los clientes.
- **El simulador mostraba la lista de clientes** y herramientas técnicas.
- **Errores de texto:**
  - período `2026-11` en vez de "noviembre 2026";
  - "Alta o acceso" como motivo para quien ya tiene cuenta;
  - ejemplo de mensaje que no correspondía al motivo;
  - "Escala Escala";
  - "desactivados" con el género mal;
  - CUIT sin formato en los avisos;
  - teléfono sin formato en Accesos.

**Cambios:**
- **Alta completa por el chat** (`src/modules/bot/flows-signup.ts`):
  - pide nombre y apellido, correo, CUIT (con dígito verificador), actividad y fecha de inicio;
  - permite corregir y confirma solo con botón;
  - crea la cuenta (`registerFromChannel`), vincula el número (`ALTA_BOT`) y pide el acceso al CUIT;
  - da una **contraseña temporal** que vence a las 72 h y hay que cambiar al primer ingreso (`mustChangePassword`, `tempPasswordExpiresAt`);
  - si el correo ya tiene cuenta, no la crea ni lo revela y ofrece usar otro;
  - la alternativa por la web sigue en **Prefiero la web**.
- **Ingreso**: una cuenta creada por WhatsApp puede entrar antes de confirmar el correo, porque el número vinculado prueba que es suya. Con contraseña temporal, la web lleva a elegir una propia y muestra un aviso en todas las pantallas.
- **Aviso por WhatsApp** cuando el estudio aprueba o rechaza el acceso (`notifyAccessReviewed`).
- **Ingresar y Crear cuenta con una sesión abierta**: muestran con qué cuenta estás y ofrecen **Cerrar sesión y entrar con otra cuenta** (antes redirigían sin avisar).
- **Simulador**:
  - cada navegador tiene su propio número de prueba (5555-0100 a 0999), que arranca sin cuenta, con **Usar un número nuevo**;
  - solo Ana como clienta de ejemplo;
  - herramientas técnicas plegadas y una guía "Cómo probarlo".
- **Pendiente sin contribuyente**: menú en lista con Ver estado, Consultar al estudio, Entrar a la web (otra contraseña temporal), Corregir datos y Ayuda.
- **Esquema** `whatsapp-5`: dos columnas nuevas en `User`. Probado sobre una copia de `dev.db`: sin avisos, conserva las 201 facturas.

**Pruebas ejecutadas:**
- `npm run verify` 116/116, incluidas dos nuevas: el alta completa con datos inválidos, corrección, aprobación con aviso y cambio de contraseña; y el correo ya usado.
- En el navegador, versión compilada local: 24/24.
- Simulación de Vercel: 21/21 (repetida sobre la misma base).
- A mano en la simulación de Vercel: alta por chat, aprobación en Accesos, aviso en el chat y menú completo.
- **No probado**: en Vercel real hasta publicar.

## Simulador desde la dashboard, también en Vercel ✅ (rama `feat/whatsapp-bot`, sin publicar)

- Se evaluó una base compartida en Turso y se descartó porque obligaba a crear una cuenta en otro servicio. Se sacó todo lo de Turso.
- **El simulador funciona en la compu y en la demo de Vercel**, sobre la base temporal de la demo, sin servicios nuevos:
  - se abre desde el menú con **Probar bot de WhatsApp (DEMO)**, en otra pestaña;
  - pide una sesión iniciada;
  - un administrador tiene **Restablecer demo (todos los datos)**.
- **Riesgo aceptado**: en Vercel cada instancia tiene su copia de la base. Si Vercel reinicia la demo (por falta de uso) o abre otra instancia, los datos vuelven a los de ejemplo.
  - El simulador lo detecta: cambia el identificador de la instancia (`simulatorInstance`) o se pierde la conexión o la sesión.
  - En ese caso avisa con **Recargar y empezar de nuevo**.
  - Con una sola persona probando de corrido, Vercel atiende con la misma instancia.
- **Restablecer demo conserva el secreto de las sesiones firmadas de Vercel.** Sin eso, nadie podría volver a ingresar hasta que Vercel reiniciara la demo.
- **Datos de demo**: pasaron a `src/modules/demo/seed-data.ts` (`prisma/seed.ts` los llama). La limpieza al restablecer ahora incluye las tablas del bot (`BotUpload`, `NotificationPreference`).
- **Esquema** `whatsapp-4`, igual a `whatsapp-3`. Probado sobre una copia de `dev.db`: no hay cambios que aplicar.
- **Pruebas ejecutadas**:
  - `npm run verify`: 114/114.
  - En el navegador, versión compilada local: 24/24.
  - Simulación de la demo de Vercel (`VERCEL=1`, base incluida armada por `scripts/vercel-prepare.mjs`): 21/21 de la web y del bot, incluidos el alta completa y Restablecer demo con reingreso. Después del último cambio del simulador se repitieron 18/18 (web y bot).
  - A mano en esa simulación: con el simulador abierto se reinició el servidor y apareció el aviso.
  - `dev.db` no se tocó.
- **No probado**: en Vercel real (falta pasar a `main`) y con varias instancias a la vez.
- **Guía para clientes**: `docs/guia-cliente-bot.md`.
- **Falla intermitente que ya existía**: la prueba visual de Movimientos a veces registra el error de hidratación de React #418 (anotado en el backlog).

## Verificaciones ejecutadas

- `npm run typecheck` → OK
- `npm run build` → OK (compilado en carpeta aparte para no pisar un `npm run dev` abierto)
- `npm run test:e2e` → **18/18 OK** en desarrollo y **18/18 OK** contra la simulación de Vercel (producción). Antes: **17/17 OK** (recorridos y revisión visual en 3 tamaños, sobre base nueva).
- `npm run verify` → **86/86 OK** (se sumó el caso de escala con fecha de fin). Antes: **85/85 OK** en base aparte (y carpeta de archivos aparte, `storage-verify/`). La entrega 5 suma:
  - validación de archivos (HTML disfrazado, tipo y extensión que no coinciden, vacío, más de 10 MB, más de 3);
  - persistencia al reiniciar y clave que no sale de la carpeta;
  - recorrido cliente → estudio → cliente, en el que la nota interna no aparece en ninguna respuesta del cliente;
  - correos sin notas internas;
  - el cliente no puede escribir notas ni cambiar estados;
  - acceso cruzado a solicitudes y documentos (otro cliente y otro estudio);
  - asignación solo a personal del estudio;
  - descarga rechazada tras revocar el acceso;
  - carga del estudio con visibilidad;
  - hash alterado;
  - pago informado sin duplicados;
  - campo de canal.
- Hasta la entrega 4 (69 verificaciones): La entrega 4 suma escalas por estudio, borde de año, superposiciones, margen con exceso, escala ausente, categoría orientativa, categoría que no cambia sola, historial por fecha, conciliación tablero ↔ movimientos (3 perfiles), estados de deuda, vencimiento del día y verificación de pagos.
- El facturador (entrega 3) cubre:
  - subtotales exactos;
  - validaciones;
  - acceso cruzado;
  - **dos emisiones simultáneas con la misma clave → un solo comprobante**;
  - conflicto de clave y reemisión con otra clave;
  - suma en el tablero;
  - numeración en orden;
  - rechazo sin efecto en totales;
  - edición y borrado solo en borrador;
  - generación del PDF;
  - revocación.
- PDF revisado visualmente (incluye conceptos largos en varias líneas).

## No ejecutado todavía

- Las pruebas usan Edge en Windows. No se probó en Safari ni en un celular físico (solo con el tamaño de pantalla).
- Los campos de fecha muestran el formato del idioma del navegador (`dd/mm/aaaa` en un Edge en español).
- Sin tests E2E (Playwright) ni capturas a 390 / 1440 px.

## Próximo paso

Entrega 6: calidad y preparación para hosting (PostgreSQL, Docker Compose, tests E2E, backup y restauración de base **y archivos**, revisión visual a 390 / 768 / 1440 px).
