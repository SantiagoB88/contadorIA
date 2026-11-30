# Feedback de testing: qué se hizo, cómo se prueba y qué falta (30/11/2026)

Todo está en el repo `SantiagoB88/contadorIA`, rama `feat/piloto-vps` (commits locales; falta subirlos y desplegarlos en el VPS).
El bot de WhatsApp corre dentro de esta misma app (`src/modules/bot/`, misma base que el dashboard). El repo `Mateobonacalza/ContadorSmart` es otro bot (Express, datos simulados) y **no** participa: no se tocó.

## 1. Resumen por entrega

### 1. Consulta a ARCA al ingresar el CUIT (prioridad máxima)
- **Qué cambió:** conexión propia con WSAA y con `ws_sr_constancia_inscripcion` (`getPersona_v2`, manual V4.1 de marzo 2026). Al escribir el CUIT en el alta por WhatsApp se valida y se consulta ARCA; el resultado, la fuente y la fecha quedan en una ficha compartida que leen igual el bot y el dashboard. Cuatro resultados: verificada, sin monotributo, respuesta incompleta y **verificación pendiente** (con Reintentar y conservando el último dato verificado). La fecha de inicio se pide en el alta (solo el día si ARCA da mes y año) y, si falta, antes de emitir. Un CUIT que ya es de otro cliente no muestra nada ni da acceso.
- **Cómo se prueba:** WhatsApp → alta → CUIT → ver "Consulté tu CUIT en ARCA…". Dashboard del estudio → ficha del contribuyente → tarjeta "Situación en ARCA" (misma categoría y fecha). Bot → Categoría y límites → "Actualizar desde ARCA".
- **Bloqueado:** hace falta el certificado de homologación (trámite abajo). Sin él, el sistema funciona como antes (no consulta).

### 2. Alta y primer acceso al portal
- **Qué cambió:** el bot ya no manda contraseña. Al terminar el alta dice a qué correo mandó la activación; el correo tiene un único botón **Activar mi cuenta** (enlace de un solo uso, vence a las 72 h). El botón abre `/activar`: elegir contraseña → entra directo al panel. Abrir el enlace (o la vista previa del correo) no lo consume. En el bot: **Reenviar correo** y **Corregir correo** (cada uno invalida el enlace anterior; hasta 3 correos cada 10 minutos). Las cuentas existentes siguen entrando igual.
- **Cómo se prueba:** alta por WhatsApp con tu correo → abrir el correo en el celular → Activar mi cuenta → elegir contraseña → tu panel. Probar también Mi cuenta → Entrar a la web → Reenviar correo.
- **Pendiente externo:** probarlo con correo real en un celular (en el VPS tienen que estar cargadas las variables SMTP y `APP_URL=https://contadoria.co`).

### 3. Mi resumen y Categoría y límites
- **Qué cambió:** Mi resumen abre directo el mes actual (fecha de Argentina) y abajo **Cambiar período**. Tres situaciones: "Facturación del período: $0" (cero confirmado), importe "(parcial)" y "No hay información disponible para este período". Textos concretos en lugar de "el estudio no cargó…". Categoría y límites muestra la categoría verificada en ARCA con su fecha, la registrada por el estudio, el **período que se evalúa** (12 meses hasta la fecha de corte, con aviso para quien tiene menos antigüedad) y "cuánto queda" solo si se puede calcular. En el bot se puede ver otra fecha (categoría y tope de ese momento).
- **Cómo se prueba:** bot → Mi resumen (un toque) → Cambiar período → Mes anterior. Dashboard → Inicio y Categoría y límites.

### 4. Documentos y circuito del PDF
- **Qué cambió:** el menú Documentos muestra Constancia de inscripción, Comprobante de pago de la cuota, Constancia de recategorización y Otro documento. Las tres primeras crean la solicitud con **un toque** y devuelven el número (sin "¿Lo pedimos?"); Otro documento pide una breve descripción. Después se puede agregar un comentario. Resumen de facturación salió de este menú; Declaración o formulario se pide por "Otro documento" (los pedidos viejos quedan como estaban). Sin duplicados: evento repetido de WhatsApp, botón viejo o pedido abierto del mismo tipo devuelven la misma solicitud. Si falla el envío del PDF, en la solicitud del estudio aparece **Reintentar envío** (mismo pedido, mismo envío).
- **Cómo se prueba:** WhatsApp → Documentos → Constancia de inscripción → número S-XXXXXX. Dashboard del estudio → Bandeja → esa solicitud → responder con el PDF y estado Resuelta → el PDF llega al chat.

### 5. Mi estudio
- **Qué cambió:** en el menú principal, **Mi estudio** reemplaza a "Mis solicitudes" y "Hablar con el estudio", con **Nueva consulta** y **Ver mis solicitudes** (número, asunto y estado del contribuyente elegido, y acceso al historial completo en el portal).
- **Cómo se prueba:** con una cuenta que maneja varios contribuyentes, cambiar de contribuyente y ver que cada uno muestra solo sus pedidos.

### 6. Factura C con CAE (WSFEv1, homologación)
- **Qué cambió:** se conserva el armado de la factura y el alta del receptor. Al empezar, el bot muestra los datos del emisor (incluida la fecha de inicio, que pide si falta). Se mantiene la confirmación antes de emitir. Estados: borrador, simulación, pendiente de verificación, rechazada y autorizada (punto de venta, número, CAE y vencimiento). Si se pierde la respuesta, se consulta a ARCA antes de reemitir. Dos emisiones a la vez se ordenan solas. PDF con el CAE y el código QR de ARCA (marcado como homologación) en la web.
- **Cómo se prueba:** con `ARCA_WSFE_ENV=HOMOLOGACION`: Facturación → Preparar factura → … → Confirmar y pedir CAE.
- **Bloqueado:** la misma habilitación de WSASS, autorizando además el servicio `wsfe`.

## 2. Pruebas ejecutadas

| Prueba | Resultado | Con qué |
|---|---|---|
| `npm run typecheck` | OK | — |
| `npm run verify` (servicios, bot y web sin navegador) | **151/151 OK** | Datos simulados: padrón simulado y doble de WSFE que imita a ARCA |
| `tests/arca.ts` (WSAA, padrón y WSFE sin red) | **10/10 OK** | Ejemplos del manual oficial; firma CMS real con openssl; contenido del QR de ARCA |
| `next build` (producción) | OK | — |
| Pruebas de navegador (`npm run test:e2e`, versión compilada) | **27 OK**, 1 omitida (solo Vercel), 1 intermitente conocida (#418 en Mis ingresos) que pasó al repetir | Copia fuera de OneDrive, Edge, datos simulados; incluye la activación por correo en el navegador |
| Padrón de homologación (`dummy`) | **OK, ARCA real** | appserver/authserver/dbserver OK |
| `getPersona_v2` con token falso | **ARCA real** responde "Token malformado" | Confirma el formato del pedido |
| WSAA homologación con certificado autofirmado | **ARCA real** responde `cms.cert.untrusted` | Confirma firma y envío |
| WSFEv1 homologación `FEDummy` | **OK, ARCA real** | — |
| `FECompUltimoAutorizado` con token falso | **ARCA real** responde error 600 | Confirma el formato del pedido |

Nuevas pruebas: A1–A4 (alta con ARCA, ARCA caído y reintento, CUIT ajeno, sin monotributo), activación por correo (enlace de un uso, reenviar, corregir, límite), E3 (Mi resumen: con facturación, cero confirmado, sin información, cambio de período, fecha histórica), P1–P3 (Documentos en un toque, evento repetido, PDF al chat correcto, reintento sin otro pedido), E5 (Mi estudio con varios contribuyentes), W1–W6 (CAE, rechazo, respuesta perdida en los dos sentidos, dos emisiones simultáneas, bot).

**Pendiente de prueba externa:** consulta autenticada al padrón y CAE de homologación (falta el certificado); correo real en un celular; WhatsApp real con el número de Meta en el VPS.

## 3. Configuración del VPS

Archivo: `/etc/contadorsmart/contadorsmart.env` (root, permisos 600). Después de cambiarlo: `systemctl restart contadorsmart`.

| Variable | Valor | Para qué |
|---|---|---|
| `APP_URL` | `https://contadoria.co` | Que el botón "Activar mi cuenta" apunte al dominio correcto |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | los del proveedor de correo | Que los correos salgan de verdad |
| `ARCA_PADRON_ENV` | `HOMOLOGACION` | Activa la consulta al padrón |
| `ARCA_HOMO_CUIT` | CUIT del certificado (11 números) | Quién consulta/emite en homologación |
| `ARCA_HOMO_CERT` | `/etc/contadorsmart/arca/homo.crt` | Certificado de WSASS |
| `ARCA_HOMO_KEY` | `/etc/contadorsmart/arca/homo.key` | Clave privada (nunca sale del VPS) |
| `ARCA_TA_DIR` | `/etc/contadorsmart/arca/ta` | Tickets del WSAA |
| `ARCA_WSFE_ENV` | `HOMOLOGACION` | Activa la factura C con ARCA |
| `ARCA_HOMO_PTO_VTA` | por ejemplo `1` | Punto de venta de prueba |
| `ARCA_WSFE_CUITS` (opcional) | CUIT emisores separados por coma | Por defecto, el del certificado |

Producción va aparte, con `ARCA_PROD_*` y `ARCA_PROD_PTO_VTA` (no mezclar).

**Actualizar el código conservando los datos** (en el VPS, como root): `umask 022; cd /opt/contadorsmart && git pull && npm ci && npm run build && chmod -R a+rX /opt/contadorsmart && chown -R contadorsmart:contadorsmart .next && systemctl restart contadorsmart`. Al arrancar, `scripts/server-start.mjs` aplica los cambios de la base (tablas nuevas `PadronCheck` y `ArcaLock`, columnas nuevas de facturas) **sin borrar datos**. Conviene una copia antes: `cp /var/lib/contadorsmart/contadorsmart.db /var/lib/contadorsmart/respaldo-$(date +%F).db`.

**Trámite del certificado (lo hace Santiago o el contador, con su clave fiscal de persona física):** pasos exactos en `docs/arca-integracion.md` → "Trámite: certificado de homologación". Resumen: adherir WSASS → generar clave y pedido en el VPS → crear el certificado en WSASS → autorizar `ws_sr_constancia_inscripcion` y `wsfe` → cargar variables → verificar con `scripts/arca-diagnostico.ts` (tiene que decir "ticket de acceso OK" y mostrar la última Factura C autorizada).

## 4. Guion corto de demo para Fer y Rodrigo

1. **Alta por CUIT:** desde un celular, escribir "hola" al número del bot → Quiero registrarme → nombre, correo, CUIT.
2. **Categoría verificada:** el bot muestra "Consulté tu CUIT en ARCA: Inscripción y categoría verificadas…" y pide solo el día de inicio. Al terminar: "Tu situación en ARCA". En el dashboard del estudio, la ficha muestra la misma categoría y fecha.
3. **Activación por correo:** abrir el correo en el celular → Activar mi cuenta → elegir contraseña → entra al panel.
4. **Resumen mensual:** bot → Mi resumen (un toque, mes actual) → Cambiar período → Mes anterior.
5. **Pedido de constancia:** bot → Documentos → Constancia de inscripción → número de solicitud.
6. **Ticket en el dashboard:** el contador abre la Bandeja, ve **una** solicitud del cliente correcto, adjunta el PDF y la marca Resuelta.
7. **PDF en WhatsApp:** el PDF llega al mismo chat; la solicitud figura Resuelta en Mi estudio → Ver mis solicitudes.
8. **Segunda prueba, factura C de homologación:** Facturación → Preparar factura (muestra emisor e inicio de actividad) → receptor → concepto → Confirmar y pedir CAE → "Factura C 0000X-0000000Y autorizada por ARCA en homologación… CAE …" y PDF en la web.

Los pasos 2 y 8 necesitan el certificado de homologación. Sin él, el paso 2 sigue sin consulta y el 8 emite en simulación (marcado así en pantalla).
