# ContadorSmart

Proyecto separado de PullMen. Portal para monotributistas + backoffice del estudio. Spec original: `ContadorSmart_Plan_para_Claude.docx` (resumido en `docs/plan-desarrollo.md`).

## Antes de trabajar

Leé `docs/estado.md`, `docs/decisiones.md` y `docs/backlog.md`. Mantenelos actualizados al terminar cada entrega. No declares como probado algo que no corriste.

## Comandos

- `npm run dev` (crea la base si falta), `npm run typecheck`, `npm run build`, `npm run verify`
- `npm run test:e2e`: pruebas en el navegador (Edge) sobre una copia aparte en el puerto 3100 con `prisma/e2e.db` (no toca `dev.db`). Las capturas quedan en `capturas-e2e/`.
- Si cambia `prisma/schema.prisma`, subir `SCHEMA_VERSION` en `src/lib/schema-version.ts`.
- `npm run db:reset` borra todo: no correrlo sin confirmación del usuario.
- El usuario prueba la app por su cuenta con `npm run dev`; no levantar el servidor salvo que lo pida.

## Reglas del código

- Todo cálculo en el servidor, en `src/modules/*`. Las pantallas solo muestran.
- Importes en centavos `BigInt`; fechas contables como texto `YYYY-MM-DD` (hora de Argentina).
- El estudio y los permisos salen de la sesión (`requireUser` / `requireAdmin` + `getAuthorizedTaxpayer`), nunca de parámetros del navegador.
- Nunca mostrar un cero cuando faltan datos: usar la cobertura (`DataCoverage`).
- La categoría registrada solo la cambia el estudio (`CategoryHistory`); el sistema nunca la cambia solo. La sugerencia por ingresos se muestra como "orientativa".
- Deudas: una lista vacía no es "sin deuda". Solo una revisión del estudio con fecha (`DebtReview`) permite decir "Sin deuda informada".
- Escalas por estudio, versionadas y sin superposiciones (`src/modules/fiscal/scales.ts`).
- Archivos: solo PDF/PNG/JPEG validados por contenido, guardados en `storage/` con nombre aleatorio (`src/providers/storage.ts`); la descarga siempre pasa por `getAuthorizedDocument`. Las notas internas (`INTERNA`) y documentos `INTERNO` nunca se devuelven a un cliente: filtrarlos en la consulta.
- Formularios con Server Actions: usar `ActionForm` + `useActionForm` (`src/components/ActionForm.tsx`), no `<form action>`, para que React no vacíe ni desarme el formulario después de enviar.
- Interfaz en español de Argentina. Todo lo simulado se marca como DEMO.
- Bot de WhatsApp: vive en `src/modules/bot/` y usa los mismos servicios que la web (ver `docs/whatsapp-contratos.md`). La identidad sale solo del vínculo verificado (`ChannelLink`); nunca pedir clave fiscal ni contraseña por chat. El simulador (`/dev/whatsapp`) solo existe en local.
- Clave fiscal guardada (opcional, pedido del usuario): solo se carga en la web (Mi perfil → Clave fiscal), cifrada con AES-256-GCM y la llave `FISCAL_VAULT_KEY` del entorno (`src/modules/fiscal/vault.ts`). Solo un administrador la ve, reingresando su contraseña; cada vista va a la auditoría y avisa por correo al cliente. Nunca escribirla en registros, correos, auditoría, la copia de la demo ni WhatsApp.
- Fuera de alcance por ahora: IA, ARCA real, cobros, plantillas de WhatsApp.
