import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { ACCESS_STATUS, ROLES } from "@/lib/constants";
import { formatCuit } from "@/lib/cuit";
import { formatDateTimeAR } from "@/lib/dates";
import { verifyPassword } from "@/lib/crypto";
import { clearAttempts, isRateLimited, registerFailedAttempt, type CurrentUser } from "@/lib/auth";
import { getAuthorizedTaxpayer } from "@/modules/taxpayers/access";
import { mail } from "@/providers/mail";

// Clave fiscal guardada por el cliente (opcional), pedido del usuario (02/12/2026) aun sabiendo el riesgo.
// Reglas:
// - Cifrado AES-256-GCM. La llave sale de FISCAL_VAULT_KEY (32 bytes en base64), del entorno del servidor: nunca va a
//   la base, al repositorio ni a los registros. Sin esa variable, la función está apagada (no se guarda nada).
// - El cifrado va atado al estudio y al contribuyente (datos asociados): una fila copiada a otro contribuyente no se
//   puede descifrar.
// - El cliente con acceso aprobado la guarda, la reemplaza o la borra. Nunca la vuelve a ver (ya la sabe).
// - Solo un administrador del estudio la ve, y tiene que volver a escribir su contraseña. Cada vista queda en la
//   auditoría y les llega un correo a los clientes con acceso (sin la clave).
// - Nunca se escribe en un registro, un correo, un evento de auditoría ni un mensaje de WhatsApp.

export const VAULT_KEY_VERSION = 1;
const MAX_LENGTH = 100;

export type VaultResult = { ok: true; message: string } | { ok: false; message: string; fieldErrors?: Record<string, string> };
export type RevealResult = { ok: true; secret: string; message: string } | { ok: false; message: string; fieldErrors?: Record<string, string> };

let keyForTests: Buffer | null | undefined;
/** Para las pruebas: fija la llave (o null para simular que falta). `undefined` vuelve a leer el entorno. */
export function setVaultKeyForTests(key: Buffer | null | undefined) {
  keyForTests = key;
}

function vaultKey(): Buffer | null {
  if (keyForTests !== undefined) return keyForTests;
  const raw = process.env.FISCAL_VAULT_KEY?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

/** El guardado de claves está activo (hay una llave válida en el servidor). */
export function vaultEnabled(): boolean {
  return vaultKey() !== null;
}

/** Motivo para el estudio cuando está apagado (para el cliente se muestra un texto general). */
export const VAULT_SETUP_HINT =
  "Falta la variable FISCAL_VAULT_KEY en el servidor (32 bytes en base64; se genera con: openssl rand -base64 32).";

const aad = (studyId: string, taxpayerId: string) => Buffer.from(`contadoria:clave-fiscal:${studyId}:${taxpayerId}`);

export function encryptSecret(secret: string, studyId: string, taxpayerId: string, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(studyId, taxpayerId));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64") };
}

export function decryptSecret(row: { ciphertext: string; iv: string; authTag: string }, studyId: string, taxpayerId: string, key: Buffer) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(row.iv, "base64"));
  decipher.setAAD(aad(studyId, taxpayerId));
  decipher.setAuthTag(Buffer.from(row.authTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

/** Estado para mostrar (nunca la clave): si está guardada, cuándo y las últimas vistas del estudio. */
export async function getVaultStatus(user: CurrentUser, taxpayerId: string) {
  const taxpayer = await getAuthorizedTaxpayer(user, taxpayerId);
  if (!taxpayer) return null;
  const row = await prisma.fiscalCredential.findUnique({
    where: { taxpayerId: taxpayer.id },
    select: { updatedAt: true, lastViewedAt: true, studyId: true },
  });
  const saved = row && row.studyId === taxpayer.studyId ? row : null;
  const events = await prisma.auditEvent.findMany({
    where: { studyId: taxpayer.studyId, entity: "FiscalCredential", entityId: taxpayer.id, action: "FISCAL_KEY_VIEWED" },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { createdAt: true, actorId: true },
  });
  const actors = await prisma.user.findMany({
    where: { id: { in: events.map((e) => e.actorId).filter((id): id is string => !!id) } },
    select: { id: true, name: true },
  });
  const name = new Map(actors.map((a) => [a.id, a.name]));
  return {
    enabled: vaultEnabled(),
    saved: !!saved,
    savedAt: saved?.updatedAt ?? null,
    views: events.map((e) => ({ at: e.createdAt, by: (e.actorId && name.get(e.actorId)) || "Estudio" })),
  };
}

/** El cliente con acceso (o el estudio) guarda o reemplaza la clave. Exige el consentimiento explícito. */
export async function saveFiscalKey(user: CurrentUser, taxpayerId: string, secret: string, consent: boolean): Promise<VaultResult> {
  const key = vaultKey();
  if (!key) return { ok: false, message: "El guardado de la clave fiscal todavía no está disponible." };
  const taxpayer = await getAuthorizedTaxpayer(user, taxpayerId);
  if (!taxpayer) return { ok: false, message: "No tenés acceso a ese contribuyente." };
  if (!secret) return { ok: false, message: "Revisá los datos.", fieldErrors: { secret: "Escribí tu clave fiscal." } };
  if (secret.length > MAX_LENGTH) return { ok: false, message: "Revisá los datos.", fieldErrors: { secret: "La clave es demasiado larga." } };
  if (!consent) {
    return { ok: false, message: "Revisá los datos.", fieldErrors: { consent: "Para guardarla tenés que aceptar que el estudio la pueda ver." } };
  }
  const enc = encryptSecret(secret, taxpayer.studyId, taxpayer.id, key);
  const existed = await prisma.fiscalCredential.findUnique({ where: { taxpayerId: taxpayer.id }, select: { id: true } });
  const now = new Date();
  await prisma.fiscalCredential.upsert({
    where: { taxpayerId: taxpayer.id },
    update: { ...enc, keyVersion: VAULT_KEY_VERSION, savedById: user.id, consentAt: now, lastViewedAt: null, lastViewedById: null },
    create: { ...enc, keyVersion: VAULT_KEY_VERSION, studyId: taxpayer.studyId, taxpayerId: taxpayer.id, savedById: user.id, consentAt: now },
  });
  await audit({
    studyId: taxpayer.studyId,
    actorId: user.id,
    action: existed ? "FISCAL_KEY_REPLACED" : "FISCAL_KEY_SAVED",
    entity: "FiscalCredential",
    entityId: taxpayer.id,
    detail: `${taxpayer.name} (CUIT ${formatCuit(taxpayer.cuit)})`,
  });
  return { ok: true, message: existed ? "Clave fiscal reemplazada. La anterior se borró." : "Clave fiscal guardada de forma cifrada." };
}

/** Borra la clave guardada (el cliente o el estudio). */
export async function deleteFiscalKey(user: CurrentUser, taxpayerId: string): Promise<VaultResult> {
  const taxpayer = await getAuthorizedTaxpayer(user, taxpayerId);
  if (!taxpayer) return { ok: false, message: "No tenés acceso a ese contribuyente." };
  const { count } = await prisma.fiscalCredential.deleteMany({ where: { taxpayerId: taxpayer.id, studyId: taxpayer.studyId } });
  if (count === 0) return { ok: true, message: "No había ninguna clave guardada." };
  await audit({
    studyId: taxpayer.studyId,
    actorId: user.id,
    action: "FISCAL_KEY_DELETED",
    entity: "FiscalCredential",
    entityId: taxpayer.id,
    detail: `${taxpayer.name} (CUIT ${formatCuit(taxpayer.cuit)})`,
  });
  return { ok: true, message: "Clave fiscal borrada." };
}

/**
 * Un administrador ve la clave. Tiene que volver a escribir su contraseña (con límite de intentos). Queda en la
 * auditoría y se avisa por correo a cada cliente con acceso aprobado al contribuyente.
 */
export async function revealFiscalKey(user: CurrentUser, taxpayerId: string, password: string): Promise<RevealResult> {
  if (user.role !== ROLES.ADMIN) return { ok: false, message: "Solo el estudio puede ver la clave guardada." };
  const key = vaultKey();
  if (!key) return { ok: false, message: VAULT_SETUP_HINT };
  const taxpayer = await getAuthorizedTaxpayer(user, taxpayerId);
  if (!taxpayer) return { ok: false, message: "No tenés acceso a ese contribuyente." };
  const limitKey = `vault:${user.id}`;
  if (isRateLimited(limitKey)) return { ok: false, message: "Hubo demasiados intentos. Esperá unos minutos y volvé a probar." };
  const admin = await prisma.user.findUnique({ where: { id: user.id }, select: { passwordHash: true, active: true } });
  if (!admin?.active || !password || !(await verifyPassword(password, admin.passwordHash))) {
    registerFailedAttempt(limitKey);
    return { ok: false, message: "Revisá los datos.", fieldErrors: { password: "La contraseña no es correcta." } };
  }
  clearAttempts(limitKey);
  const row = await prisma.fiscalCredential.findUnique({ where: { taxpayerId: taxpayer.id } });
  if (!row || row.studyId !== taxpayer.studyId) return { ok: false, message: "Este contribuyente no guardó su clave fiscal." };
  let secret: string;
  try {
    secret = decryptSecret(row, taxpayer.studyId, taxpayer.id, key);
  } catch {
    // Llave distinta a la que la cifró, o datos alterados. Sin detalles en el registro.
    console.error("[clave fiscal] No se pudo descifrar una clave guardada (¿cambió FISCAL_VAULT_KEY?).");
    return { ok: false, message: "No se pudo abrir la clave guardada. Pedile al cliente que la vuelva a cargar." };
  }
  const now = new Date();
  await prisma.fiscalCredential.update({ where: { id: row.id }, data: { lastViewedAt: now, lastViewedById: user.id } });
  await audit({
    studyId: taxpayer.studyId,
    actorId: user.id,
    action: "FISCAL_KEY_VIEWED",
    entity: "FiscalCredential",
    entityId: taxpayer.id,
    detail: `${taxpayer.name} (CUIT ${formatCuit(taxpayer.cuit)})`,
  });
  const clients = await prisma.user.findMany({
    where: { active: true, studyId: taxpayer.studyId, role: ROLES.CLIENTE, accesses: { some: { taxpayerId: taxpayer.id, status: ACCESS_STATUS.APROBADO } } },
    select: { email: true, name: true },
  });
  for (const c of clients) {
    await mail.send({
      to: c.email,
      subject: "El estudio vio tu clave fiscal guardada",
      body:
        `Hola, ${c.name.split(" ")[0]}:\n\n` +
        `${user.name} (${user.studyName}) vio la clave fiscal que guardaste en ContadorIA para ${taxpayer.name} ` +
        `(CUIT ${formatCuit(taxpayer.cuit)}) el ${formatDateTimeAR(now)}.\n\n` +
        "Si no lo esperabas, cambiá tu clave fiscal en ARCA y borrala de ContadorIA desde Mi perfil → Clave fiscal.\n",
    });
  }
  return { ok: true, secret, message: "Se registró que la viste y se le avisó al cliente." };
}
