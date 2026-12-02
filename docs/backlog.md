# Backlog

## Próximas entregas (ver plan-desarrollo.md)

- [x] Registro, verificación de correo local, recuperación de contraseña
- [x] Solicitud de asociación por CUIT, aprobación / rechazo / revocación, suspensión de usuarios
- [ ] Rol **operador** con clientes asignados (quedó fuera de la entrega 2 para mantenerla simple)
- [x] Facturador demo con idempotencia y PDF sin validez fiscal
- [x] Facturador: nota de crédito C por el total (simulada o con CAE) y umbral de identificación del consumidor final
- [ ] Facturador: nota de crédito parcial, emitirla desde el bot, editar/eliminar receptores guardados, otros puntos de venta
- [x] Facturas autorizadas por ARCA en producción suman como ingresos (las de homologación no)
- [ ] WhatsApp: número propio con nombre visible "ContadorIA" y verificación de la empresa en Meta (trámite del estudio)
- [x] Escalas versionadas editables, historial de categoría, deudas y vencimientos
- [x] Deudas: que el cliente pueda informar un pago con un comprobante adjunto
- [ ] Escalas: borrar una versión cargada por error (hoy se corrige editándola)
- [ ] Generador de volumen (50 clientes, 5.000 movimientos) para probar rendimiento
- [x] Solicitudes al contador, mensajes, notas internas, documentos
- [x] Documentos: borrar o reemplazar un archivo de la ficha subido por error, con motivo (los adjuntos de solicitudes siguen con "Dejar de compartir")
- [ ] Análisis antimalware de archivos antes de un piloto con archivos reales
- [x] Solicitudes: búsqueda (número, CUIT, contribuyente, asunto) y páginas de 50 en la bandeja
- [x] Bot de WhatsApp integrado: alta, vinculación, consultas, solicitudes, simulador y webhook
- [x] WhatsApp: botones y listas, factura guiada, pago informado, documentos, derivación al estudio, retomar y opciones vencidas
- [x] WhatsApp: limpieza de archivos recibidos por el bot (24 horas)
- [ ] WhatsApp: recordatorios de vencimientos (necesita un proceso periódico y plantillas de Meta)
- [ ] WhatsApp: evaluar WhatsApp Flows para formularios largos (requiere configuración en Meta)
- [ ] WhatsApp: probar con el número de prueba de Meta (necesita cuenta de Meta for Developers y túnel)
- [ ] WhatsApp: plantillas aprobadas para avisos fuera de la ventana de 24 h
- [ ] WhatsApp: confirmar el formato del número argentino al responder (la documentación de Meta no lo aclara)
- [x] Simulador del bot desde el menú de la dashboard, también en la demo de Vercel (base temporal, con aviso de reinicio)
- [x] Alta completa por el chat con contraseña temporal; aviso de aprobación por WhatsApp
- [x] Acceso inmediato para CUIT nuevos (aviso al estudio) y cuentas de la demo en todas las copias de Vercel
- [x] Demo de Vercel: la conversación del simulador y la cuenta sobreviven a reinicios y a publicaciones nuevas
- [x] Blanquear clave desde Accesos (contraseña temporal de 72 horas)
- [x] Testing con usuarios: alta sin fecha de inicio, receptores CUIT → datos → alias, configuración y pedido de ayuda, Mi resumen sin derivación, texto del límite
- [ ] Facturación recurrente (propuesta en docs/propuesta-facturacion-recurrente.md, con preguntas)
- [ ] Ingresos Brutos (alcance a definir: docs/propuesta-ingresos-brutos.md)
- [x] Integración con ARCA: cliente WSAA y padrón (ws_sr_constancia_inscripcion, getPersona_v2), ficha compartida y alta por CUIT (docs/arca-integracion.md)
- [ ] ARCA: certificado de homologación (WSASS) y autorización a ws_sr_constancia_inscripcion → probar la consulta autenticada (trámite con clave fiscal)
- [x] ARCA: emisión de factura C con WSFEv1 en homologación (código y pruebas con doble; falta autorizar wsfe en WSASS)
- [x] ARCA: código QR (RG 4892) en el PDF de facturas autorizadas (30/11/2026)
- [x] ARCA: identificar al consumidor final desde $10.000.000 (constante en src/modules/billing/consumer-threshold.ts; validar la norma con el estudio)
- [ ] ARCA: concepto (productos/servicios) por factura en lugar de uno por configuración
- [ ] ARCA: certificado de producción y delegación de cada cliente
- [x] Clave fiscal guardada y cifrada (Mi perfil → Clave fiscal; el estudio la ve con su contraseña, con auditoría y aviso) (02/12/2026)
- [ ] Clave fiscal guardada: cargar `FISCAL_VAULT_KEY` en el VPS y guardar una copia de la llave fuera del servidor
- [ ] Clave fiscal guardada: rotación de la llave (hoy `keyVersion` = 1; cambiarla deja ilegibles las guardadas)
- [x] Feedback de testing, entregas 2 a 5: activación por correo, Mi resumen, Documentos, Mi estudio
- [ ] Probar la activación por correo real en un celular (SMTP y APP_URL en el VPS)
- [ ] Recategorización: validar con el estudio el período oficial (semestral) y la regla para contribuyentes con menos de 12 meses
- [x] ARCA: límite de consultas por número en el alta (5 CUIT distintos y 15 consultas cada 24 h; pasado el tope el alta sigue sin verificar)
- [x] Solicitudes por WhatsApp: dos eventos idénticos exactamente a la vez devuelven la misma solicitud (también el pago informado)
- [ ] Revisar `src/app/(app)/loading.tsx` (archivo local sin commitear): con él, la navegación a Movimientos no terminaba en la versión compilada
- [x] Demo de Vercel: solicitudes, facturas, documentos (datos) y demás creados en la demo viajan en el navegador y se ven en todas las copias
- [ ] Demo de Vercel: los archivos de documentos quedan en la copia que los recibió (la descarga desde otra copia pide reintentar); para compartirlos hace falta almacenamiento compartido
- [ ] WhatsApp real en un link público: requiere una base compartida (se evaluó Turso y se descartó por necesitar una cuenta externa)
- [x] Piloto VPS: PDF del estudio al chat, herramientas de demo cerradas, arranque con base propia, systemd y Caddy (docs/despliegue-hostinger.md)
- [ ] Piloto VPS: desplegar y probar con Meta real (dominio, app de Meta, recorrido desde el celular)
- [ ] WhatsApp: plantillas aprobadas para avisar fuera de las 24 horas (hoy el PDF solo sale dentro de la ventana)
- [x] Piloto: copias de seguridad diarias de /var/lib/contadorsmart con restauración (docs/copias-de-seguridad.md; falta instalar el timer en el VPS)
- [ ] Piloto: correo real (SMTP) y copia fuera del VPS (Hostinger o bajada periódica)
- [ ] WhatsApp real en Railway (prueba temporal, base propia de Railway): código listo (railway.json, scripts/railway-start.mjs, docs/railway-bot.md); falta crear el servicio y probar con Meta
- [ ] Prueba visual intermitente: error de hidratación #418 en Movimientos (probable `<noscript>` dentro del selector de contribuyente)
- [x] WhatsApp: reintento automático cada 2 minutos de eventos de Meta fallidos de las últimas 6 horas (src/instrumentation.ts)
- [ ] Migrar a PostgreSQL + Docker Compose + migraciones versionadas, backup y restauración (base **y** carpeta `storage/`)
- [x] Tests E2E (Playwright) y revisión visual a 390 / 768 / 1440 px
- [ ] Probar en Safari / iPhone real y en Firefox
- [ ] Tablas del backoffice (resumen, escalas, últimos comprobantes) en formato tarjeta para celular: hoy se desplazan dentro de su recuadro

- [x] UX parte 1 de `docs/propuesta-ux.md`: menú agrupado, nombres y entrada del estudio a "Hoy"
- [ ] UX parte 2: Inicio del cliente "Para hacer ahora" (respeta el plan)
- [ ] UX parte 3: patrón de pantalla y contribuyente elegido para toda la web
- [ ] UX parte 4: pantallas del estudio (Hoy con filtros, ficha con pestañas, Accesos dividido, Bandeja simple)
- [x] UX parte 5: Mi perfil en pestañas (?pestana=) y barra inferior de accesos rápidos en celular

## Deuda técnica conocida

- Error de hidratación de React #418 intermitente en Mi resumen → movimientos (cliente, escritorio) en el e2e visual del 01/12/2026: pasó al repetir. Revisar fechas u horas que se formatean distinto en el servidor y en el navegador.
- Prueba M10 (pedido de ayuda con dos clics a la vez) falló una vez el 01/12/2026 creando dos solicitudes; pasó al repetir. Revisar el bloqueo de `requestHelp` con SQLite.

- El límite de intentos (login, registro, recuperación) vive en memoria: se reinicia al reiniciar el servidor y no sirve con varias instancias.
- `npm audit` reporta vulnerabilidades en herramientas de build (postcss interno de Next 15, deepmerge-ts de Prisma CLI). Se resuelven con Next 16 / Prisma 7, que son cambios mayores: evaluar antes de publicar.
- No hay ESLint configurado (el build lo omite; los tipos se chequean con `npm run typecheck`).
- Las sesiones y tokens vencidos no se limpian de la base (no afecta el funcionamiento).
- El esquema se aplica con `prisma db push` (sin historial de migraciones). Pasar a `prisma migrate` junto con PostgreSQL.
- El correo no se puede cambiar desde el perfil (requiere re-verificación).

## Ingreso, correo y planes (19/11/2026)

- [x] Correo real por SMTP (falta cargar las variables en el VPS)
- [x] Confirmar la cuenta por WhatsApp al ingresar y después el correo
- [x] Ingresar con correo, CUIT o DNI
- [x] Planes de suscripción con módulos por cliente (web y WhatsApp)
- [ ] Planes: ocultar en Inicio los datos de módulos que el plan no incluye (hoy Inicio muestra el resumen completo)
- [ ] Planes: precio y cobro (fuera de alcance por ahora)
- [ ] Correo: versión HTML con la marca y dominio propio con SPF/DKIM para que no caiga en spam
