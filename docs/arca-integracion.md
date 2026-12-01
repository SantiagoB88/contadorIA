# Acceso web y etapa fiscal: estado y decisiones pendientes

## Circuito actual (revisado en el código, noviembre 2026)

- **Alta por WhatsApp** (`src/modules/bot/flows-signup.ts`):
  - pide nombre, correo, CUIT y actividad (ya no la fecha de inicio);
  - crea la cuenta con una contraseña temporal de 72 horas, guardada con el hash del sistema (bcrypt, `src/lib/crypto.ts`), que hay que cambiar al entrar;
  - vincula el número y pide el acceso al CUIT;
  - termina con el **próximo paso** y los botones "Mi configuración" y "Necesito ayuda".
- **Dependencia del administrador**: si el CUIT es nuevo para el estudio, el acceso es inmediato. Si el CUIT ya es de otro cliente del estudio, lo aprueba el estudio, para que nadie vea datos ajenos sabiendo un CUIT. Es la única intervención administrativa, y es deliberada.
- **Correo**:
  - se manda un enlace de confirmación con un token aleatorio, guardado como hash, que vence y sirve una sola vez (`AuthToken`);
  - **en modo DEMO los correos no salen**: quedan en `OutboxEmail` y se ven en `/dev/correos`. No hay un proveedor de correo real configurado.
  - Mientras el correo no esté confirmado, se puede entrar a la web igual si el WhatsApp quedó vinculado (prueba que el teléfono es de la persona).
- **Estado de configuración** (`src/modules/profile/setup.ts`): lo ven igual la web (Mi perfil → Tu configuración) y el bot (Mi cuenta → Mi configuración). Muestra:
  - contraseña propia;
  - correo confirmado;
  - WhatsApp;
  - acceso al CUIT;
  - fecha de inicio;
  - **conexión con ARCA: "todavía no disponible"**, que nunca se muestra como lista.
- **Pedido de ayuda**:
  - "Necesito ayuda / Solicitar una llamada" crea una solicitud con el tema `AYUDA`, que el estudio ve en la Bandeja;
  - hay un solo pedido abierto por persona, aunque se repita o haya doble clic;
  - no se promete un horario y se pide no escribir contraseñas.
- **Retomar**: el estado se calcula siempre desde la base, así que se puede retomar desde cualquier canal sin crear otra cuenta. "Entrar a la web" en el bot recuerda los datos de ingreso y puede generar otra contraseña temporal solo mientras la persona no haya elegido la suya.

## ARCA: lo que dice la documentación (verificado el 16/11/2026)

- Los web services de ARCA se autentican con el **WSAA**:
  - certificado digital X.509 emitido por ARCA;
  - un Ticket de Acceso por servicio;
  - ambientes separados de homologación y producción.

  [WSAA](https://www.arca.gob.ar/ws/documentacion/wsaa.asp), [Arquitectura](https://www.afip.gob.ar/ws/documentacion/arquitectura-general.asp).
- **Consulta de datos de un CUIT** (razón social, condición): servicio "Padrón Constancia de Inscripción" (`ws_sr_constancia_inscripcion`), que reemplaza a Padrón A5. Ver [catálogo de WS](https://www.arca.gob.ar/ws/documentacion/catalogo.asp).
- **Emisión de facturas**: WSFEv1. Para emitir en nombre de un contribuyente, el contribuyente **delega el servicio** en el CUIT de quien lo usa (el estudio) desde el "Administrador de Relaciones de Clave Fiscal", y el estudio acepta la designación. Ver la [guía de ARCA sobre delegación](https://www.afip.gob.ar/guias/paso-a-paso/Como-delego-servicios-para-que-utilicen-en-mi-nombre-como-se-acepta-delegacion.pdf).
- Conclusión: **la integración no requiere guardar la clave fiscal personal del cliente.** Lo que se guarda es el certificado y la clave privada del estudio (secretos del servidor, nunca en la base ni en tickets). El cliente hace una vez la delegación en el sitio de ARCA, con su propia clave fiscal.
- Los nombres exactos de menús y servicios hay que confirmarlos en el portal vigente antes de implementar: parte del detalle encontrado viene de proveedores privados (yo-facturo.com, afipsdk.com), no de ARCA.

## Qué quedó hecho y qué no

- **Implementado:**
  - conector de padrón con interfaz y manejo de fallas (`src/providers/padron.ts`). Hoy responde "no disponible" y el recorrido pide la razón social a mano. En las pruebas se usan dobles;
  - estado de configuración;
  - pedido de ayuda;
  - próximo paso en el bot.
- **No implementado (decisiones pendientes):**
  1. ¿En qué momento se exige completar la etapa fiscal? Por ejemplo: antes de la primera emisión real, o al darse de alta.
  2. ¿Qué operaciones quedan habilitadas antes? Hoy todo es simulación: consultar, preparar facturas en modo demo, pedir documentos y hacer solicitudes.
  3. Mecanismo: ¿certificado del estudio con delegación de cada cliente (lo recomendado por la documentación), o certificado propio de cada cliente?
  4. ¿Quién gestiona el certificado y en qué ambiente se homologa primero?
  5. Proveedor de correo real para producción (hoy solo la bandeja local).

## Padrón de ARCA conectado (30/11/2026)

### Qué backend atiende el bot

- El webhook de WhatsApp (`src/app/api/whatsapp/webhook`) y el motor del bot (`src/modules/bot/`) viven **en esta misma app Next.js**, con la misma base SQLite (Prisma) que el dashboard. En el VPS (`https://contadoria.co`, rama `feat/piloto-vps`) corre esto.
- `Mateobonacalza/ContadorSmart` (remoto `mateo`) es otro bot, en Express, con datos simulados (`server/flows/mockBackend.js`) y sin base compartida. **No participa** del flujo que corre: no se tocó.

### Qué se implementó

- Cliente propio del **WSAA** (`src/providers/arca/wsaa.ts`): arma el TRA, lo firma como CMS con `openssl` (la clave privada nunca la lee la app: se le pasa la ruta a openssl), lo manda a `LoginCms` y guarda el ticket (token y sign, unas 12 h) en un archivo del servidor con permisos 600 (`ARCA_TA_DIR`). Reutiliza el ticket hasta 10 minutos antes de vencer, porque ARCA rechaza pedir otro si hay uno vigente.
- Cliente del padrón **`ws_sr_constancia_inscripcion`, método `getPersona_v2`** (`src/providers/arca/padron-ws.ts`), según el manual oficial V4.1 (marzo 2026). Lee nombre, tipo de persona, monotributo (categoría, desde cuándo, actividad, alta del impuesto 20), régimen general y errores.
- **Ficha compartida** (`PadronCheck`, `src/modules/fiscal/padron.ts`): cada consulta se guarda con resultado, fuente (homologación, producción o simulado) y fecha. La web y el bot leen la misma fila y usan el mismo texto (`padronLines`). Cuatro resultados:
  1. **Inscripción y categoría verificadas** (monotributo con categoría);
  2. **Sin inscripción en monotributo** (régimen general, CUIT inactivo o inexistente);
  3. **Respuesta incompleta** (por ejemplo, monotributo sin categoría o constancia bloqueada);
  4. **Verificación pendiente** (ARCA no respondió o hay un problema de configuración): se puede **reintentar** y se sigue mostrando el **último dato verificado con su fecha**.
- **Alta por WhatsApp**: al escribir el CUIT se valida el formato y se consulta ARCA. Si el CUIT ya es de otro cliente del estudio no se muestra nada (ni de ARCA ni de su ficha) y el acceso lo sigue aprobando el estudio: consultar un CUIT no da acceso a facturación, documentos ni historial.
- **Fecha de inicio**: el alta la pide. Si ARCA informa solo año y mes, se pide **solo el día** tal como figura en la constancia. Se puede dejar para después; antes de emitir se vuelve a pedir (también solo el día si ARCA dio el mes) y el borrador se retoma.
- **Dónde se ve**: bot → Categoría y límites (con "Actualizar desde ARCA" o "Reintentar en ARCA"); web → ficha del contribuyente en el estudio (con el motivo técnico) y Categoría y límites del cliente (botón Reintentar / Actualizar); Mi configuración muestra el estado.
- La **categoría registrada** sigue siendo la del estudio (`CategoryHistory`): ARCA nunca la cambia sola.
- Sin `ARCA_PADRON_ENV` el sistema funciona como antes (no consulta, no frena el alta).
- Diagnóstico sin tocar la base: `npx tsx scripts/arca-diagnostico.ts [CUIT]`.

### Probado de verdad contra ARCA (30/11/2026, desde la compu)

- Padrón de homologación, método `dummy`: `appserver OK, authserver OK, dbserver OK`.
- `getPersona_v2` con un token inválido: ARCA responde `Token malformado` (el formato del pedido es correcto y ya valida credenciales).
- WSAA de homologación con un certificado autofirmado descartable: responde `cms.cert.untrusted` (la firma y el envío funcionan; falta un certificado emitido por ARCA).
- Dato: el manual V4.1 indica `awshomo.arca.gob.ar`, pero ese nombre **no existe en DNS** todavía; `awshomo.afip.gov.ar` sí responde. Se usa el segundo por defecto y se puede cambiar con `ARCA_HOMO_PADRON_URL`.

**Falta para la consulta autenticada:** un certificado de homologación emitido por ARCA (WSASS) y la autorización al servicio. Es un trámite con clave fiscal: no se puede hacer desde acá.

### Trámite: certificado de homologación (lo hace quien tenga clave fiscal de persona física, nivel 3)

Quién: Santiago o el contador, con **su** clave fiscal de persona física (WSASS no acepta la de una empresa). Nadie la comparte por chat.

1. **Adherir WSASS**: entrar a ARCA con clave fiscal → *Administrador de Relaciones de Clave Fiscal* → *Adherir servicio* → buscar **WSASS - Autogestión Certificados Homologación** y confirmarlo. Cerrar sesión y volver a entrar: tiene que aparecer en *Mis servicios*. El recorrido exacto de menús está en el manual oficial de adhesión: https://www.arca.gob.ar/ws/WSASS/WSASS_como_adherirse.pdf (no lo pudimos leer completo; confirmarlo ahí).
2. **Generar la clave y el pedido en el VPS** (así la clave privada nunca sale del servidor). Reemplazar `20123456789` por el CUIT de quien hace el trámite:
   ```
   sudo mkdir -p /etc/contadorsmart/arca && cd /etc/contadorsmart/arca
   sudo openssl genrsa -out homo.key 2048
   sudo openssl req -new -key homo.key -subj "/C=AR/O=ContadorIA/CN=contadoria-homo/serialNumber=CUIT 20123456789" -out homo.csr
   sudo cat homo.csr
   ```
3. **Crear el certificado**: WSASS → *Nuevo Certificado* → alias `contadoria-homo` → pegar el contenido de `homo.csr` → *Crear DN y Obtener Certificado*. Copiar el texto `-----BEGIN CERTIFICATE----- …` y guardarlo en el VPS como `/etc/contadorsmart/arca/homo.crt`.
4. **Autorizar el servicio**: WSASS → *Crear Autorización a Servicio* → alias `contadoria-homo` → *CUIT representado*: el mismo CUIT → servicio **ws_sr_constancia_inscripcion** → *Crear Autorización de Acceso*. Para la factura C de homologación (entrega 6) repetir con el servicio **wsfe**.
5. **Permisos** (solo el usuario del servicio lee la clave): `sudo chown -R contadorsmart:contadorsmart /etc/contadorsmart/arca && sudo chmod 700 /etc/contadorsmart/arca && sudo chmod 600 /etc/contadorsmart/arca/*` (`contadorsmart` es el usuario del servicio en systemd).
6. **Variables** en `/etc/contadorsmart/contadorsmart.env` (`nano /etc/contadorsmart/contadorsmart.env`): `ARCA_PADRON_ENV=HOMOLOGACION`, `ARCA_HOMO_CUIT` (el CUIT del certificado), `ARCA_HOMO_CERT=/etc/contadorsmart/arca/homo.crt`, `ARCA_HOMO_KEY=/etc/contadorsmart/arca/homo.key`, `ARCA_TA_DIR=/etc/contadorsmart/arca/ta`. Para la factura C de prueba, además: `ARCA_WSFE_ENV=HOMOLOGACION` y `ARCA_HOMO_PTO_VTA` (un punto de venta, por ejemplo `1`; en homologación no hace falta darlo de alta). Opcionales: `ARCA_WSFE_CUITS` (emisores habilitados, por defecto el CUIT del certificado) y `ARCA_WSFE_CONCEPTO` (1 productos, 2 servicios —por defecto—, 3 ambos). Reiniciar: `systemctl restart contadorsmart`.
7. **Verificar** (en el VPS, como root): `bash -c 'set -a; . /etc/contadorsmart/contadorsmart.env; set +a; cd /opt/contadorsmart && runuser -p -u contadorsmart -- env HOME=/var/lib/contadorsmart node node_modules/tsx/dist/cli.mjs scripts/arca-diagnostico.ts'`. Corre como el usuario del servicio, así el ticket queda guardado con el dueño correcto y la app lo reutiliza. Tiene que decir `WSAA: ticket de acceso OK`, mostrar los datos del CUIT del certificado y, si configuraste la factura, `última Factura C autorizada = N`. Después, en el bot: Categoría y límites → *Actualizar desde ARCA*.

Errores frecuentes: WSFE `600` (token: falta autorizar **wsfe** en WSASS o el CUIT emisor no está en la autorización), `cms.cert.untrusted` (el certificado no es de WSASS o es de producción), `coe.notAuthorized` (falta el paso 4, o la autorización se dio a **otro alias**: si se crea un certificado nuevo, hay que autorizar ese alias nuevo; `openssl x509 -in homo.crt -noout -subject` muestra cuál usa el servidor, y en el desplegable de WSASS el servicio que aparece primero es `arbccf`, no el nuestro), "No existe persona con ese Id" en el padrón de homologación (normal: la base de prueba no tiene los CUIT reales; con producción sí aparecen), `xml.generationTime.invalid` (el reloj del servidor está corrido: revisar `timedatectl`), `Token malformado`/`cuitRepresentada` (el CUIT de `ARCA_HOMO_CUIT` no es el del certificado o no está en la autorización).

### Producción (más adelante, separado)

- Certificado con *Administración de Certificados Digitales* (clave fiscal del CUIT del estudio) a partir de otro CSR generado en el VPS (`prod.key`/`prod.csr`), y en el *Administrador de Relaciones* asociarlo al servicio **ws_sr_constancia_inscripcion** (y a **wsfe** para facturar). Guías oficiales: https://www.arca.gob.ar/ws/documentacion/wsaa.asp.
- Variables propias: `ARCA_PADRON_ENV=PRODUCCION`, `ARCA_PROD_CUIT`, `ARCA_PROD_CERT`, `ARCA_PROD_KEY`. Las de homologación no se mezclan.
- Para emitir por cada cliente, cada contribuyente delega el web service de facturación en el CUIT del estudio (ver arriba) — entrega 6.

## Factura C con WSFEv1 (30/11/2026)

- Cliente propio (`src/providers/arca/wsfe.ts`): `FECompUltimoAutorizado`, `FECAESolicitar` y `FECompConsultar`, con el mismo certificado y ticket del WSAA (servicio `wsfe`).
- Se activa por emisor: `ARCA_WSFE_ENV` + punto de venta + `ARCA_WSFE_CUITS`. Los demás contribuyentes siguen en simulación. En homologación solo se puede emitir para los CUIT autorizados en WSASS (normalmente, el propio).
- Estados en pantalla y en el bot: **Borrador**, **Emitida (simulación)**, **Pendiente de verificación con ARCA**, **Rechazada** y **Autorizada por ARCA (con CAE)**. Se guardan punto de venta, número, CAE, vencimiento del CAE, resultado y observaciones.
- **Respuesta perdida:** el número se guarda antes de pedir el CAE. Si ARCA no contesta, la factura queda *Pendiente de verificación* y, antes de reemitir, se consulta ese número con `FECompConsultar`: si ARCA la tiene con el mismo total, queda autorizada con ese CAE; si no, vuelve a borrador.
- **Dos emisiones a la vez** para el mismo emisor y punto de venta: un bloqueo en la base (`ArcaLock`) las ordena; cada una toma el número siguiente.
- Factura C: `ImpNeto = ImpTotal`, sin IVA discriminado; receptor CUIT (80), DNI (96) o sin identificar (99); `CondicionIVAReceptorId` según la condición del receptor (1 RI, 4 exento, 5 consumidor final, 6 monotributo). Concepto por defecto: servicios, con período del 1.º del mes a la fecha de la factura y vencimiento de pago igual a la fecha.
- PDF con número, CAE y vencimiento; en homologación con marca "HOMOLOGACIÓN - SIN VALIDEZ FISCAL". Código QR de ARCA (RG 4892): URL `https://www.afip.gob.ar/fe/qr/?p=` + JSON versión 1 en base64 (`src/modules/billing/arca-qr.ts`). Solo en facturas autorizadas; en homologación el QR no encuentra el comprobante en ARCA (se aclara en el PDF).
- Las autorizadas en homologación **no suman** como ingresos.
- Probado de verdad: `FEDummy` de homologación OK y `FECompUltimoAutorizado` con token falso → error 600 (formato correcto). **Falta** la autorización de `wsfe` en WSASS para pedir un CAE real de prueba.

## Nota de crédito C (01/12/2026)

- Tipo de comprobante 13, con la factura asociada en `CbtesAsoc` (tipo 11, punto de venta, número, CUIT del emisor y fecha) después de `CondicionIVAReceptorId`. El período del servicio es el de la factura que anula. Numeración propia (`FECompUltimoAutorizado` con tipo 13) y el mismo bloqueo por emisor, punto de venta y tipo.
- Solo por el total y una por factura. Si la factura tiene CAE, la nota de crédito se pide a ARCA en el mismo ambiente; si hoy no hay conexión para ese emisor, no se emite (nunca se simula la anulación de una factura real).
- Probado con el doble de WSFEv1 de `tests/verify.ts` (W7, W8). **Falta** probarla contra ARCA en homologación cuando esté el certificado: emitir una factura de prueba, anularla y revisar que ARCA acepte el `CbtesAsoc`.

## Consultar un comprobante en ARCA (solo lectura)

`npx tsx scripts/arca-consultar-comprobante.ts <CUIT> <tipo 11|13> <punto de venta> <número> [fecha] [total] [CAE] [vto]` usa la configuración de `ARCA_WSFE_ENV` y FECompConsultar. Distingue "consulta fallida" (no se sabe si existe) de "ARCA informa que no existe" (error 602). Con los datos del PDF arma la tabla Dato / PDF / ARCA / Coincide. No imprime token, firma ni certificado.
