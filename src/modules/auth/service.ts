import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { ROLES, TOKEN_TYPE } from "@/lib/constants";
import { randomInt } from "node:crypto";
import { hashPassword, hashToken, newRandomToken } from "@/lib/crypto";
import { mail } from "@/providers/mail";

// Lógica de cuentas sin dependencias de Next: la usan las Server Actions y las verificaciones.

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
/** El enlace de "Activar mi cuenta" vence a las 72 horas. */
export const ACTIVATION_HOURS = 72;
const ACTIVATION_TTL_MS = ACTIVATION_HOURS * 60 * 60 * 1000;

type TokenType = (typeof TOKEN_TYPE)[keyof typeof TOKEN_TYPE];

/** Crea un token de un solo uso e invalida los anteriores del mismo tipo. Devuelve el token en claro. */
export async function issueToken(userId: string, type: TokenType): Promise<string> {
  const token = newRandomToken();
  const ttl = type === TOKEN_TYPE.VERIFICAR_CORREO ? VERIFY_TTL_MS : type === TOKEN_TYPE.ACTIVAR_CUENTA ? ACTIVATION_TTL_MS : RESET_TTL_MS;
  await prisma.$transaction([
    prisma.authToken.updateMany({ where: { userId, type, usedAt: null }, data: { usedAt: new Date() } }),
    prisma.authToken.create({
      data: { userId, type, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ttl) },
    }),
  ]);
  return token;
}

/** Marca el token como usado y devuelve el userId. Null si no existe, venció o ya se usó. */
export async function consumeToken(token: string, type: TokenType): Promise<string | null> {
  if (!token) return null;
  const row = await prisma.authToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.type !== type || row.usedAt || row.expiresAt < new Date()) return null;
  // updateMany con usedAt: null evita que dos pedidos simultáneos usen el mismo token.
  const { count } = await prisma.authToken.updateMany({
    where: { id: row.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  return count === 1 ? row.userId : null;
}

/** Valida sin consumir (para mostrar la pantalla de restablecer solo si el enlace sirve). */
export async function isTokenUsable(token: string, type: TokenType): Promise<boolean> {
  if (!token) return false;
  const row = await prisma.authToken.findUnique({ where: { tokenHash: hashToken(token) } });
  return !!row && row.type === type && !row.usedAt && row.expiresAt >= new Date();
}

export async function sendVerificationEmail(user: { id: string; email: string; name: string }, origin: string) {
  const token = await issueToken(user.id, TOKEN_TYPE.VERIFICAR_CORREO);
  await mail.send({
    to: user.email,
    subject: "Confirmá tu correo en ContadorIA",
    body: `Hola ${user.name}:\n\nPara activar tu cuenta, abrí este enlace (vence en 24 horas):\n${origin}/verificar?token=${token}\n\nSi no creaste una cuenta, ignorá este correo.`,
  });
}

export type LoginIdentifier = { kind: "EMAIL" | "CUIT" | "DNI"; value: string };

/** Lo que la persona escribió en "Correo, CUIT o DNI". Null si no es ninguno de los tres. */
export function parseLoginIdentifier(input: string): LoginIdentifier | null {
  const raw = input.trim();
  if (raw.includes("@")) {
    const email = raw.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 200 ? { kind: "EMAIL", value: email } : null;
  }
  // CUIT o DNI: se aceptan puntos, guiones y espacios ("20-12345678-3", "12.345.678").
  if (!/^[\d.\-\s]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11) return { kind: "CUIT", value: digits };
  if (digits.length === 7 || digits.length === 8) return { kind: "DNI", value: digits.padStart(8, "0") };
  return null;
}

/**
 * Cuentas que podrían corresponder al identificador. Por CUIT o DNI solo cuentan los accesos que el estudio aprobó
 * (un pedido sin aprobar no alcanza: cualquiera puede declarar un CUIT). El DNI es el que está dentro del CUIT
 * (dígitos 3 a 10). Si hay varias, quien llama prueba la contraseña con cada una.
 */
export async function findLoginCandidates(id: LoginIdentifier) {
  if (id.kind === "EMAIL") {
    const user = await prisma.user.findUnique({ where: { email: id.value } });
    return user ? [user] : [];
  }
  const cuitFilter = id.kind === "CUIT" ? { cuit: id.value } : { cuit: { contains: id.value } };
  const accesses = await prisma.taxpayerAccess.findMany({
    where: { status: "APROBADO", taxpayer: cuitFilter, user: { role: ROLES.CLIENTE } },
    include: { user: true, taxpayer: { select: { cuit: true } } },
    take: 20,
  });
  const matches = accesses.filter((a) => (id.kind === "CUIT" ? true : a.taxpayer.cuit.slice(2, 10) === id.value));
  return [...new Map(matches.map((a) => [a.user.id, a.user])).values()].slice(0, 5);
}

export type RegisterInput ={ name: string; email: string; phone: string; password: string };

/**
 * Registra un cliente. Si el correo ya existe no se informa en pantalla (no se revela quién tiene cuenta):
 * se le manda un aviso al dueño del correo.
 */
export async function registerUser(input: RegisterInput, origin: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const email = input.email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    await mail.send({
      to: email,
      subject: "Ya tenés una cuenta en ContadorIA",
      body: `Hola:\n\nAlguien intentó crear una cuenta con este correo, pero ya tenés una.\nSi no recordás la contraseña, podés recuperarla en:\n${origin}/recuperar\n\nSi no fuiste vos, ignorá este correo.`,
    });
    return { ok: true };
  }

  const study = await prisma.study.findFirst({ where: { acceptsSignups: true }, orderBy: { createdAt: "asc" } });
  if (!study) return { ok: false, error: "El registro no está habilitado en este momento." };

  const user = await prisma.user.create({
    data: {
      studyId: study.id,
      email,
      name: input.name.trim(),
      phone: input.phone.trim(),
      passwordHash: await hashPassword(input.password),
      role: ROLES.CLIENTE,
    },
  });
  await audit({ studyId: study.id, actorId: user.id, action: "USER_REGISTER", entity: "User", entityId: user.id });
  await sendVerificationEmail(user, origin);
  return { ok: true };
}

export async function verifyEmail(token: string): Promise<boolean> {
  const userId = await consumeToken(token, TOKEN_TYPE.VERIFICAR_CORREO);
  if (!userId) return false;
  const user = await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
  await audit({ studyId: user.studyId, actorId: user.id, action: "EMAIL_VERIFIED", entity: "User", entityId: user.id });
  return true;
}

/** Siempre termina igual para quien lo pide: no revela si el correo existe. */
export async function requestPasswordReset(emailInput: string, origin: string) {
  const email = emailInput.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.active) return;
  const token = await issueToken(user.id, TOKEN_TYPE.RESTABLECER_CLAVE);
  await mail.send({
    to: user.email,
    subject: "Restablecé tu contraseña de ContadorIA",
    body: `Hola ${user.name}:\n\nPara elegir una contraseña nueva, abrí este enlace (vence en 1 hora y sirve una sola vez):\n${origin}/restablecer?token=${token}\n\nSi no lo pediste, ignorá este correo: tu contraseña no cambia.`,
  });
  await audit({ studyId: user.studyId, actorId: user.id, action: "PASSWORD_RESET_REQUEST", entity: "User", entityId: user.id });
}

/** Cambia la contraseña con un token válido y cierra todas las sesiones abiertas. */
export async function resetPassword(token: string, newPassword: string): Promise<boolean> {
  const userId = await consumeToken(token, TOKEN_TYPE.RESTABLECER_CLAVE);
  if (!userId) return false;
  const passwordHash = await hashPassword(newPassword);
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.update({
      where: { id: userId },
      // Recibir el correo de recuperación también prueba que el correo es suyo.
      data: { passwordHash, emailVerifiedAt: new Date(), mustChangePassword: false, tempPasswordExpiresAt: null },
    });
    await tx.session.deleteMany({ where: { userId } });
    return u;
  });
  await audit({ studyId: user.studyId, actorId: user.id, action: "PASSWORD_RESET", entity: "User", entityId: user.id });
  return true;
}

/** La contraseña temporal que da el asistente de WhatsApp vence a las 72 horas y hay que cambiarla al entrar. */
export const TEMP_PASSWORD_HOURS = 72;
// Sin letras ni números que se confundan al copiarla (0/O, 1/l/I).
const TEMP_LETTERS = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
const TEMP_DIGITS = "23456789";

/**
 * Contraseña temporal legible, por ejemplo "Kx7mPq4tZr9w": siempre con letras y números y sin guiones ni espacios,
 * para que se copie entera con un doble clic (con guiones el navegador cortaba la selección en el primero).
 */
export function newTempPassword(): string {
  const group = () =>
    [TEMP_LETTERS, TEMP_LETTERS, TEMP_DIGITS, TEMP_LETTERS].map((set) => set[randomInt(set.length)]).join("");
  return group() + group() + group();
}

/** Genera una contraseña temporal nueva para la cuenta (reemplaza la anterior) y cierra sus sesiones. */
export async function issueTempPassword(userId: string): Promise<string> {
  const password = newTempPassword();
  const user = await prisma.user.update({
    where: { id: userId },
    data: {
      passwordHash: await hashPassword(password),
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() + TEMP_PASSWORD_HOURS * 60 * 60 * 1000),
    },
  });
  await prisma.session.deleteMany({ where: { userId } });
  await audit({ studyId: user.studyId, actorId: user.id, action: "TEMP_PASSWORD_ISSUED", entity: "User", entityId: user.id });
  return password;
}

export type ChannelSignupResult = { ok: true; userId: string } | { ok: false; reason: "EMAIL_EN_USO" | "CERRADO"; message: string };

// ───────────── Activación de la cuenta por correo (alta desde WhatsApp) ─────────────
// La persona termina el alta en el chat y recibe un correo con un único botón, "Activar mi cuenta". El enlace sirve
// una sola vez, vence a las 72 horas y se invalida al reenviar o corregir el correo. Abrir el enlace (o que lo abra la
// vista previa del correo) no consume nada: se consume recién al guardar la contraseña elegida. Por chat nunca se da
// ni se pide una contraseña.

/** Cuenta creada por WhatsApp que todavía no eligió su contraseña (no tiene una temporal del estudio). */
export function isPendingActivation(user: { mustChangePassword: boolean; tempPasswordExpiresAt: Date | null }): boolean {
  return user.mustChangePassword && !user.tempPasswordExpiresAt;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Correo con un único botón principal. El texto plano lleva el mismo enlace para los clientes de correo sin HTML. */
export function activationEmail(name: string, link: string) {
  const first = name.trim().split(/\s+/)[0] || "Hola";
  const body = `Hola ${first}:\n\nTu cuenta de ContadorIA está casi lista. Para activarla, abrí este enlace desde el celular o la compu, elegí tu contraseña y entrás directo a tu panel:\n\n${link}\n\nEl enlace sirve una sola vez y vence en ${ACTIVATION_HOURS} horas. Si no pediste esta cuenta, ignorá este correo.`;
  const html = `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;padding:28px">
<tr><td style="font-size:20px;font-weight:bold;color:#112D4E;padding-bottom:12px">Hola ${escapeHtml(first)}</td></tr>
<tr><td style="font-size:16px;line-height:1.5;padding-bottom:24px">Tu cuenta de ContadorIA está casi lista. Tocá el botón, elegí tu contraseña y entrás directo a tu panel.</td></tr>
<tr><td align="center" style="padding-bottom:24px"><a href="${escapeHtml(link)}" style="display:inline-block;background:#2457D6;color:#ffffff;text-decoration:none;font-size:18px;font-weight:bold;padding:16px 32px;border-radius:10px">Activar mi cuenta</a></td></tr>
<tr><td style="font-size:13px;line-height:1.5;color:#475569">El botón sirve una sola vez y vence en ${ACTIVATION_HOURS} horas. Si no pediste esta cuenta, ignorá este correo.</td></tr>
</table></td></tr></table></body></html>`;
  return { subject: "Activá tu cuenta de ContadorIA", body, html };
}

/** Manda (o reenvía) el correo de activación. Invalida el enlace anterior. */
export async function sendActivationEmail(user: { id: string; email: string; name: string }, origin: string) {
  const token = await issueToken(user.id, TOKEN_TYPE.ACTIVAR_CUENTA);
  const message = activationEmail(user.name, `${origin.replace(/\/$/, "")}/activar?token=${token}`);
  await mail.send({ to: user.email, ...message });
}

/** Elige la contraseña con un enlace de activación válido. Confirma el correo (lo recibió) y cierra otras sesiones. */
export async function activateAccount(token: string, password: string): Promise<string | null> {
  const userId = await consumeToken(token, TOKEN_TYPE.ACTIVAR_CUENTA);
  if (!userId) return null;
  const passwordHash = await hashPassword(password);
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.update({
      where: { id: userId },
      data: { passwordHash, emailVerifiedAt: new Date(), mustChangePassword: false, tempPasswordExpiresAt: null },
    });
    await tx.session.deleteMany({ where: { userId } });
    await tx.authToken.updateMany({ where: { userId, type: TOKEN_TYPE.VERIFICAR_CORREO, usedAt: null }, data: { usedAt: new Date() } });
    return u;
  });
  await audit({ studyId: user.studyId, actorId: user.id, action: "ACCOUNT_ACTIVATED", entity: "User", entityId: user.id });
  return user.id;
}

export type ActivationResult = { ok: true; email: string } | { ok: false; reason: "YA_ACTIVA" | "EMAIL_INVALIDO" | "EMAIL_EN_USO"; message: string };

/** Reenvía el correo de activación (solo cuentas que todavía no eligieron su contraseña). */
export async function resendActivation(userId: string, origin: string): Promise<ActivationResult> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!isPendingActivation(user)) return { ok: false, reason: "YA_ACTIVA", message: "Tu cuenta ya está activada." };
  await sendActivationEmail(user, origin);
  await audit({ studyId: user.studyId, actorId: user.id, action: "ACTIVATION_RESENT", entity: "User", entityId: user.id });
  return { ok: true, email: user.email };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Corrige el correo de una cuenta sin activar y manda el enlace a la dirección nueva (el anterior deja de servir). */
export async function changePendingEmail(userId: string, newEmail: string, origin: string): Promise<ActivationResult> {
  const email = newEmail.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 120) return { ok: false, reason: "EMAIL_INVALIDO", message: "Ese correo no parece válido." };
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!isPendingActivation(user)) return { ok: false, reason: "YA_ACTIVA", message: "Tu cuenta ya está activada: el correo lo cambia el estudio." };
  if (email === user.email) return resendActivation(userId, origin);
  if (await prisma.user.findUnique({ where: { email } })) {
    return { ok: false, reason: "EMAIL_EN_USO", message: "No podemos usar ese correo. Probá con otro." };
  }
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { email, emailVerifiedAt: null } }),
    prisma.authToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } }),
  ]);
  await audit({ studyId: user.studyId, actorId: user.id, action: "ACTIVATION_EMAIL_CHANGED", entity: "User", entityId: user.id });
  await sendActivationEmail({ id: user.id, email, name: user.name }, origin);
  return { ok: true, email };
}

/**
 * Alta de un cliente desde el asistente de WhatsApp. No se da ni se pide una contraseña por chat: se manda el correo
 * de activación y la persona elige la suya. Mientras tanto la cuenta tiene una contraseña aleatoria que nadie conoce.
 * Si el correo ya tiene cuenta no se crea otra: se le avisa al dueño del correo, igual que en el registro web.
 */
export async function registerFromChannel(input: { name: string; email: string; phone: string }, origin: string): Promise<ChannelSignupResult> {
  const email = input.email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    await mail.send({
      to: email,
      subject: "Ya tenés una cuenta en ContadorIA",
      body: `Hola:\n\nAlguien intentó crear una cuenta con este correo desde WhatsApp, pero ya tenés una.\nSi fuiste vos, vinculá tu WhatsApp desde la web (Mi perfil → WhatsApp). Si no recordás la contraseña: ${origin}/recuperar\n\nSi no fuiste vos, ignorá este correo.`,
    });
    return { ok: false, reason: "EMAIL_EN_USO", message: "No pudimos crear la cuenta con ese correo." };
  }
  const study = await prisma.study.findFirst({ where: { acceptsSignups: true }, orderBy: { createdAt: "asc" } });
  if (!study) return { ok: false, reason: "CERRADO", message: "El registro no está habilitado en este momento." };

  const user = await prisma.user.create({
    data: {
      studyId: study.id,
      email,
      name: input.name.trim(),
      phone: input.phone,
      passwordHash: await hashPassword(newRandomToken()), // nadie la conoce: se elige al activar
      role: ROLES.CLIENTE,
      mustChangePassword: true,
      tempPasswordExpiresAt: null,
    },
  });
  await audit({ studyId: study.id, actorId: user.id, action: "USER_REGISTER", entity: "User", entityId: user.id, detail: "Alta desde WhatsApp" });
  await sendActivationEmail(user, origin);
  return { ok: true, userId: user.id };
}
