// Verificaciones rápidas sin servidor: `npm run verify`.
// Corre sobre una base aparte recién sembrada (scripts/verify.mjs), nunca sobre la de `npm run dev`.
import assert from "node:assert/strict";
import { compare } from "bcryptjs";
import { prisma } from "@/lib/db";
import { formatARS, parseAmountToCents } from "@/lib/money";
import { todayAR } from "@/lib/dates";
import type { CurrentUser } from "@/lib/auth";
import { alertLevel, getDashboardData, periodRanges, resolveCutDate } from "@/modules/dashboard/metrics";
import { getAccessibleTaxpayers, getAuthorizedTaxpayer } from "@/modules/taxpayers/access";
import { cuitCheckDigit, isValidCuit, normalizeCuit } from "@/lib/cuit";
import { parseStartDate, setStartDate } from "@/modules/taxpayers/start-date";
import { ArcaError, setPadronConsultantForTests, setPadronForTests, simulatedPadron } from "@/providers/padron";
import { consultPadron, getPadronView, PADRON_NOT_CONFIGURED, PADRON_STATUS, padronEnabled, padronLines, padronSetupHint, refreshTaxpayerPadron, SIGNUP_LIMIT } from "@/modules/fiscal/padron";
import { contactCard, contactVcf } from "@/lib/whatsapp-contact";
import { limitDetail, limitHeadline, limitText } from "@/modules/dashboard/limit-text";
import { billingDetail, billingHeadline, billingSituation } from "@/modules/dashboard/period-text";
import { getSetup, requestHelp } from "@/modules/profile/setup";
import { passwordProblem } from "@/lib/crypto";
import { TOKEN_TYPE } from "@/lib/constants";
import { activateAccount, findLoginCandidates, isTokenUsable, parseLoginIdentifier, registerUser, requestPasswordReset, resetPassword, verifyEmail } from "@/modules/auth/service";
import { mail, setMailTransportForTests, smtpConfigured } from "@/providers/mail";
import { mailReachesPeople } from "@/lib/mail-status";
import { assignPlan, deletePlan, getUserModules, hasModule, listPlans, savePlan } from "@/modules/plans/service";
import { parseModules } from "@/modules/plans/catalog";
import { AUTO_APPROVAL_NOTE, adminConfirmEmail, adminResetPassword, approveRequest, rejectRequest, requestAssociation, revokeAccess, setUserActive } from "@/modules/access/service";
import { changePassword } from "@/modules/profile/service";
import { verifyPassword } from "@/lib/crypto";
import { addDaysYmd } from "@/lib/dates";
import { lineSubtotalCents, parseQuantityMilli } from "@/lib/money";
import {
  deleteDraft,
  duplicateAsDraft,
  emitInvoice,
  formatInvoiceNumber,
  getAuthorizedInvoice,
  findSavedRecipient,
  listRecipients,
  saveDraft,
  START_DATE_MISSING_TO_EMIT,
  type DraftInput,
} from "@/modules/billing/service";
import { buildInvoicePdf, invoicePdfFileName, pdfMode, PDF_BANNER, recipientLines } from "@/modules/billing/pdf";
import { PDFDocument } from "pdf-lib";
import { signedInvoiceCents } from "@/modules/billing/kinds";
import { createCreditNote, verifyInvoice } from "@/modules/billing/service";
import { caeRequestXml, type CaeRequest, type WsfeClient } from "@/providers/arca/wsfe";
import { setWsfeForTests } from "@/providers/arca/wsfe-setup";
import { COUNTED_INVOICE_STATUSES, isCountedInvoice } from "@/lib/constants";
import { computeMargin, coverageFor, getInvoices, suggestCategory, type PeriodMetric, type ScaleInfo } from "@/modules/dashboard/metrics";
import { createScaleVersion, findScaleForDate, listScales, type ScaleInput } from "@/modules/fiscal/scales";
import { getCategoryAt, setCategory } from "@/modules/fiscal/category";
import { createObligation, getDebtSummary, updateObligationStatus } from "@/modules/fiscal/obligations";
import { createHash, randomBytes } from "node:crypto";
import { decryptSecret, deleteFiscalKey, encryptSecret, getVaultStatus, revealFiscalKey, saveFiscalKey, setVaultKeyForTests } from "@/modules/fiscal/vault";
import { passwordVersion, readSession, signSession } from "@/lib/signed-session";
import { receiveInbound, retryPendingInbound, sendInvoicePdf } from "@/modules/bot/inbound";
import { retryTick } from "@/modules/bot/retry-loop";
import { consumeBotInvite, createWebLinkCode, getActiveLink, listStudyLinks, unlinkChannel } from "@/modules/bot/links";
import { metaPayload, simulatorTransport, type MessagingTransport } from "@/providers/messaging";
import { buttonsMessage, choicesOf, fallbackText, listMessage, type BotMessage } from "@/modules/bot/ui";
import { cleanupOldUploads, saveBotUpload, UPLOAD_KEEP_HOURS } from "@/modules/bot/uploads";
import { notifyRequestReply, requestCode, retryNotice } from "@/modules/bot/notify";
import { MAX_FILE_BYTES } from "@/lib/constants";
import { LocalFileStorage, storage, storageDir } from "@/providers/storage";
import {
  checkFile,
  checkFiles,
  cleanFileName,
  getAuthorizedDocument,
  listDocuments,
  readDocumentBytes,
  setDocumentVisibility,
  storeFiles,
  uploadTaxpayerDocuments,
  replaceDocumentFile,
  deleteDocument,
  type UploadFile,
} from "@/modules/documents/service";
import {
  addMessage,
  createRequest,
  getRequestForUser,
  informPayment,
  listInbox,
  INBOX_PAGE_SIZE,
  listRequestsForUser,
  updateRequest,
} from "@/modules/requests/service";

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

async function asCurrentUser(email: string): Promise<CurrentUser> {
  const u = await prisma.user.findUniqueOrThrow({ where: { email }, include: { study: true } });
  return { id: u.id, studyId: u.studyId, studyName: u.study.name, email: u.email, name: u.name, role: u.role };
}

async function main() {
  console.log("Importes");
  await check("parseo de formatos argentinos", () => {
    assert.equal(parseAmountToCents("1234"), 123400n);
    assert.equal(parseAmountToCents("1.234,56"), 123456n);
    assert.equal(parseAmountToCents("1234,5"), 123450n);
    assert.equal(parseAmountToCents("1234.56"), 123456n);
    assert.equal(parseAmountToCents("$ 1.234.567"), 123456700n);
    assert.equal(parseAmountToCents("0,10"), 10n);
    assert.equal(parseAmountToCents("12,345"), null);
    assert.equal(parseAmountToCents("abc"), null);
    assert.equal(parseAmountToCents(""), null);
  });
  await check("suma exacta de centavos (0,10 + 0,20 = 0,30)", () => {
    assert.equal(parseAmountToCents("0,10")! + parseAmountToCents("0,20")!, 30n);
    assert.match(formatARS(30n), /0,30/);
  });

  console.log("Períodos");
  await check("rangos para el 28/10/2026", () => {
    const r = periodRanges("2026-10-28");
    assert.deepEqual(r.mensual, { from: "2026-10-01", to: "2026-10-28" });
    assert.deepEqual(r.semestral, { from: "2026-07-01", to: "2026-10-28" });
    assert.deepEqual(r.anual, { from: "2026-01-01", to: "2026-10-28" });
    assert.deepEqual(r.movil12, { from: "2025-11-01", to: "2026-10-28" });
  });
  await check("bordes de semestre y año", () => {
    assert.equal(periodRanges("2026-06-30").semestral.from, "2026-01-01");
    assert.equal(periodRanges("2026-07-01").semestral.from, "2026-07-01");
    assert.equal(periodRanges("2026-01-15").movil12.from, "2025-02-01");
    assert.equal(periodRanges("2026-12-31").movil12.from, "2026-01-01");
  });

  console.log("Alertas (exactas al 80, 95 y 100 %)");
  await check("umbrales", () => {
    const limit = 1_000_000n;
    assert.equal(alertLevel(799_999n, limit), "NORMAL");
    assert.equal(alertLevel(800_000n, limit), "PREVENTIVO");
    assert.equal(alertLevel(949_999n, limit), "PREVENTIVO");
    assert.equal(alertLevel(950_000n, limit), "PROXIMO");
    assert.equal(alertLevel(1_000_000n, limit), "PROXIMO");
    assert.equal(alertLevel(1_000_001n, limit), "SUPERADO");
  });

  console.log("Perfiles de demo");
  const today = todayAR();
  const byName = async (name: string) => prisma.taxpayer.findFirstOrThrow({ where: { name } });
  const expectations: [string, string][] = [
    ["Ana Gómez", "NORMAL"],
    ["Elena Paz", "PREVENTIVO"],
    ["Martín Gómez", "PROXIMO"],
    ["Bruno Díaz", "SUPERADO"],
    ["Carla Ruiz", "NORMAL"],
  ];
  for (const [name, level] of expectations) {
    await check(`${name} → ${level}`, async () => {
      const data = await getDashboardData(await byName(name), today);
      assert.ok(data.margin.available, `margen no disponible: ${!data.margin.available && data.margin.reason}`);
      assert.equal(data.margin.level, level);
    });
  }
  await check("Carla Ruiz (sin actividad) muestra cero real, no 'sin datos'", async () => {
    const data = await getDashboardData(await byName("Carla Ruiz"), today);
    assert.equal(data.periods.find((p) => p.key === "movil12")!.totalCents, 0n);
  });
  await check("Diego Fernández → información incompleta, sin margen", async () => {
    const data = await getDashboardData(await byName("Diego Fernández"), today);
    assert.equal(data.margin.available, false);
    assert.equal(data.periods.find((p) => p.key === "movil12")!.coverage, "PARCIAL");
  });
  await check("el borrador de Ana no suma", async () => {
    const ana = await byName("Ana Gómez");
    const data = await getDashboardData(ana, today);
    const mensual = data.periods.find((p) => p.key === "mensual")!;
    const verified = await prisma.invoice.findMany({
      where: { taxpayerId: ana.id, status: "VERIFICADO", issueDate: { gte: mensual.from, lte: mensual.to } },
    });
    assert.equal(mensual.totalCents, verified.reduce((a, i) => a + i.amountCents, 0n));
  });

  console.log("Permisos y aislamiento");
  const ana = await byName("Ana Gómez");
  const bruno = await byName("Bruno Díaz");
  const elena = await byName("Elena Paz");
  const clienteA = await asCurrentUser("cliente.a@contadorsmart.local");
  const clienteB = await asCurrentUser("cliente.b@contadorsmart.local");
  const admin = await asCurrentUser("admin@contadorsmart.local");
  const otherAdmin = await asCurrentUser("admin.otro@contadorsmart.local");

  await check("cliente A ve solo a Ana y Martín", async () => {
    const names = (await getAccessibleTaxpayers(clienteA)).map((t) => t.name).sort();
    assert.deepEqual(names, ["Ana Gómez", "Martín Gómez"]);
  });
  await check("cliente A no puede abrir a Bruno por ID", async () => {
    assert.equal(await getAuthorizedTaxpayer(clienteA, bruno.id), null);
  });
  await check("cliente B no puede abrir a Ana por ID", async () => {
    assert.equal(await getAuthorizedTaxpayer(clienteB, ana.id), null);
  });
  await check("una solicitud PENDIENTE no habilita (cliente B → Elena)", async () => {
    assert.equal(await prisma.accessRequest.count({ where: { userId: clienteB.id, status: "PENDIENTE" } }), 1);
    assert.equal(await getAuthorizedTaxpayer(clienteB, elena.id), null);
  });
  await check("el admin del estudio ve a todos los de su estudio", async () => {
    assert.equal((await getAccessibleTaxpayers(admin)).length, 6);
  });
  await check("el admin de otro estudio no ve a Ana", async () => {
    assert.equal(await getAuthorizedTaxpayer(otherAdmin, ana.id), null);
    assert.ok((await getAccessibleTaxpayers(otherAdmin)).every((t) => t.studyId === otherAdmin.studyId));
  });

  console.log("Login");
  await check("contraseña de demo válida e inválida", async () => {
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "cliente.a@contadorsmart.local" } });
    assert.equal(await compare("Demo1234!", u.passwordHash), true);
    assert.equal(await compare("otra", u.passwordHash), false);
    assert.notEqual(u.passwordHash, "Demo1234!");
  });

  console.log("CUIT");
  await check("validación formal con dígito verificador", () => {
    assert.equal(isValidCuit(normalizeCuit("20-12345678-6")), true);
    assert.equal(isValidCuit("27000000014"), true);
    assert.equal(isValidCuit("20123456787"), false); // dígito incorrecto
    assert.equal(isValidCuit("99123456786"), false); // prefijo inexistente
    assert.equal(isValidCuit("2012345678"), false); // 10 dígitos
  });

  console.log("Alta, verificación y recuperación");
  const origin = "http://localhost:3000";
  const newEmail = "nuevo.cliente@contadorsmart.local";
  const lastLink = async (to: string, path: string) => {
    const m = await prisma.outboxEmail.findFirstOrThrow({ where: { to }, orderBy: { createdAt: "desc" } });
    const match = m.body.match(new RegExp(`${path}\\?token=([\\w-]+)`));
    assert.ok(match, `no hay enlace ${path} en el correo`);
    return match[1];
  };

  await check("registro crea un cliente sin verificar y manda el correo", async () => {
    const r = await registerUser({ name: "Nuevo Cliente", email: newEmail, phone: "+54 11 5555-0000", password: "Clave1234" }, origin);
    assert.equal(r.ok, true);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: newEmail } });
    assert.equal(u.role, "CLIENTE");
    assert.equal(u.emailVerifiedAt, null);
    assert.notEqual(u.passwordHash, "Clave1234");
  });
  await check("registrarse con un correo existente no crea otro usuario ni lo revela", async () => {
    const before = await prisma.user.count();
    const r = await registerUser({ name: "X", email: "cliente.a@contadorsmart.local", phone: "+54 11 5555-0001", password: "Clave1234" }, origin);
    assert.equal(r.ok, true); // misma respuesta que un alta nueva
    assert.equal(await prisma.user.count(), before);
  });
  await check("el enlace de verificación sirve una sola vez", async () => {
    const token = await lastLink(newEmail, "/verificar");
    assert.equal(await verifyEmail("token-inventado"), false);
    assert.equal(await verifyEmail(token), true);
    assert.equal(await verifyEmail(token), false);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: newEmail } });
    assert.ok(u.emailVerifiedAt);
  });
  await check("recuperación: token de un uso, cambia la clave y cierra sesiones", async () => {
    const u = await prisma.user.findUniqueOrThrow({ where: { email: newEmail } });
    await prisma.session.create({ data: { userId: u.id, tokenHash: "sesion-de-prueba", expiresAt: new Date(Date.now() + 60_000) } });
    await requestPasswordReset(newEmail, origin);
    const token = await lastLink(newEmail, "/restablecer");
    assert.equal(await isTokenUsable(token, TOKEN_TYPE.RESTABLECER_CLAVE), true);
    assert.equal(await isTokenUsable(token, TOKEN_TYPE.VERIFICAR_CORREO), false); // no sirve para otra cosa
    assert.equal(await resetPassword(token, "OtraClave99"), true);
    assert.equal(await resetPassword(token, "OtraClave99"), false);
    const after = await prisma.user.findUniqueOrThrow({ where: { email: newEmail } });
    assert.equal(await compare("OtraClave99", after.passwordHash), true);
    assert.equal(await prisma.session.count({ where: { userId: u.id } }), 0);
  });
  await check("pedir recuperación de un correo inexistente no manda nada", async () => {
    const before = await prisma.outboxEmail.count();
    await requestPasswordReset("nadie@contadorsmart.local", origin);
    assert.equal(await prisma.outboxEmail.count(), before);
  });

  console.log("Asociación por CUIT, aprobación y revocación");
  const nuevo = await asCurrentUser(newEmail);
  await check("asociarse al CUIT de un cliente existente no da acceso ni datos", async () => {
    const r = await requestAssociation(nuevo, { cuit: "27-00000001-4", name: "Ana", activity: "Diseño", category: "", startDate: "2024-01-01" });
    assert.equal(r.ok, true);
    assert.equal(await getAuthorizedTaxpayer(nuevo, ana.id), null);
    assert.equal((await getAccessibleTaxpayers(nuevo)).length, 0);
  });
  await check("CUIT inválido y solicitud duplicada se rechazan", async () => {
    const bad = await requestAssociation(nuevo, { cuit: "20123456787", name: "X", activity: "Y", category: "", startDate: "2024-01-01" });
    assert.equal(bad.ok, false);
    const dup = await requestAssociation(nuevo, { cuit: "27000000014", name: "Ana", activity: "Diseño", category: "", startDate: "2024-01-01" });
    assert.equal(dup.ok, false);
  });
  await check("un cliente no puede aprobar solicitudes", async () => {
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: nuevo.id } });
    await assert.rejects(() => approveRequest(nuevo, req.id, "", ""));
  });
  await check("el admin de otro estudio no puede aprobarla", async () => {
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: nuevo.id } });
    const r = await approveRequest(otherAdmin, req.id, "", "");
    assert.equal(r.ok, false);
  });
  await check("aprobación del estudio habilita el acceso (y no se aprueba dos veces)", async () => {
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: nuevo.id } });
    assert.equal((await approveRequest(admin, req.id, "", "Verificado por teléfono")).ok, true);
    assert.ok(await getAuthorizedTaxpayer(nuevo, ana.id));
    assert.equal((await approveRequest(admin, req.id, "", "")).ok, false);
  });
  await check("un CUIT nuevo en el estudio se habilita solo: contribuyente sin datos, acceso inmediato y aviso al estudio", async () => {
    const r = await requestAssociation(nuevo, { cuit: "20123456786", name: "Nuevo Monotributo", activity: "Programación", category: "C", startDate: "2025-03-01" });
    assert.equal(r.ok, true);
    assert.ok(r.ok && r.approved);
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: nuevo.id, cuit: "20123456786" } });
    assert.equal(req.status, "APROBADO");
    assert.equal(req.reviewNote, AUTO_APPROVAL_NOTE);
    // Ya no hace falta aprobarlo (y no se puede aprobar dos veces).
    assert.equal((await approveRequest(admin, req.id, "C", "")).ok, false);
    const tp = await prisma.taxpayer.findFirstOrThrow({ where: { cuit: "20123456786", studyId: admin.studyId } });
    assert.ok(await getAuthorizedTaxpayer(nuevo, tp.id));
    assert.ok(await prisma.outboxEmail.findFirst({ where: { to: admin.email, subject: { contains: "Cliente nuevo: Nuevo Monotributo" } } }));
    assert.equal(tp.categoryCode, "C");
    const data = await getDashboardData(tp, today);
    assert.equal(data.periods[0].totalCents, null);
    assert.equal(data.margin.available, false);
  });
  await check("rechazo exige motivo y no da acceso", async () => {
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: clienteB.id, status: "PENDIENTE" } });
    assert.equal((await rejectRequest(admin, req.id, "")).ok, false);
    assert.equal((await rejectRequest(admin, req.id, "No es titular del CUIT")).ok, true);
    assert.equal(await getAuthorizedTaxpayer(clienteB, elena.id), null);
  });
  await check("revocar corta el acceso en la siguiente consulta", async () => {
    const access = await prisma.taxpayerAccess.findFirstOrThrow({ where: { userId: nuevo.id, taxpayerId: ana.id } });
    assert.equal((await revokeAccess(admin, access.id, "")).ok, false);
    assert.equal((await revokeAccess(otherAdmin, access.id, "Prueba")).ok, false);
    assert.equal((await revokeAccess(admin, access.id, "Ya no es cliente")).ok, true);
    assert.equal(await getAuthorizedTaxpayer(nuevo, ana.id), null);
  });
  await check("suspender cierra sesiones; no se puede suspender a uno mismo", async () => {
    await prisma.session.create({ data: { userId: nuevo.id, tokenHash: "otra-sesion", expiresAt: new Date(Date.now() + 60_000) } });
    assert.equal((await setUserActive(admin, admin.id, false)).ok, false);
    assert.equal((await setUserActive(otherAdmin, nuevo.id, false)).ok, false);
    assert.equal((await setUserActive(admin, nuevo.id, false)).ok, true);
    assert.equal(await prisma.session.count({ where: { userId: nuevo.id } }), 0);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: nuevo.id } })).active, false);
    assert.equal((await setUserActive(admin, nuevo.id, true)).ok, true);
  });
  await check("el estudio confirma un correo a mano (mientras no se envían correos): solo de su estudio, una vez y con auditoría", async () => {
    const unverified = await registerUser({ name: "Sin Correo", email: "sin.correo@ejemplo.com", phone: "", password: "Prueba1234!" }, "http://localhost");
    assert.ok(unverified.ok);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "sin.correo@ejemplo.com" } });
    assert.equal((await adminConfirmEmail(otherAdmin, u.id)).ok, false); // otro estudio
    const r = await adminConfirmEmail(admin, u.id);
    assert.ok(r.ok, r.message);
    assert.ok((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).emailVerifiedAt);
    assert.equal((await adminConfirmEmail(admin, u.id)).ok, false); // ya estaba confirmado
    assert.equal(await prisma.authToken.count({ where: { userId: u.id, type: "VERIFICAR_CORREO", usedAt: null } }), 0);
    assert.ok(await prisma.auditEvent.findFirst({ where: { action: "EMAIL_CONFIRMED_BY_ADMIN", entityId: u.id, actorId: admin.id } }));
  });
  await check("el estudio blanquea la contraseña: temporal de un uso visible, cierra sesiones y avisa", async () => {
    assert.equal((await adminResetPassword(admin, admin.id)).ok, false);
    assert.equal((await adminResetPassword(otherAdmin, nuevo.id)).ok, false); // otro estudio
    await prisma.session.create({ data: { userId: nuevo.id, tokenHash: "sesion-blanqueo", expiresAt: new Date(Date.now() + 60_000) } });
    const before = await prisma.user.findUniqueOrThrow({ where: { id: nuevo.id } });
    const r = await adminResetPassword(admin, nuevo.id);
    assert.ok(r.ok && /^[A-Za-z0-9]{12}$/.test(r.tempPassword), JSON.stringify(r));
    const after = await prisma.user.findUniqueOrThrow({ where: { id: nuevo.id } });
    assert.ok(await verifyPassword(r.tempPassword, after.passwordHash));
    assert.ok(!(await verifyPassword("OtraClave99", after.passwordHash)));
    assert.equal(after.mustChangePassword, true);
    assert.ok(after.tempPasswordExpiresAt && after.tempPasswordExpiresAt > new Date());
    assert.equal(await prisma.session.count({ where: { userId: nuevo.id } }), 0);
    const mail = await prisma.outboxEmail.findFirst({ where: { to: nuevo.email }, orderBy: { createdAt: "desc" } });
    assert.match(mail!.subject, /blanqueó tu contraseña/);
    assert.ok(!mail!.body.includes(r.tempPassword), "el correo no lleva la contraseña");
    assert.ok(await prisma.auditEvent.findFirst({ where: { action: "PASSWORD_RESET_BY_ADMIN", entityId: nuevo.id, actorId: admin.id } }));
    // Para no cambiar las pruebas que siguen, vuelve a la contraseña que tenía.
    await prisma.user.update({ where: { id: nuevo.id }, data: { passwordHash: before.passwordHash, mustChangePassword: false, tempPasswordExpiresAt: null } });
  });

  console.log("Perfil");
  await check("cambiar contraseña exige la actual y cierra sesiones", async () => {
    assert.equal((await changePassword(nuevo, "incorrecta", "Nueva12345", "Nueva12345")).ok, false);
    assert.equal((await changePassword(nuevo, "OtraClave99", "corta", "corta")).ok, false);
    await prisma.session.create({ data: { userId: nuevo.id, tokenHash: "sesion-3", expiresAt: new Date(Date.now() + 60_000) } });
    assert.equal((await changePassword(nuevo, "OtraClave99", "Nueva12345", "Nueva12345")).ok, true);
    assert.equal(await prisma.session.count({ where: { userId: nuevo.id } }), 0);
  });
  await check("política de contraseñas", () => {
    assert.ok(passwordProblem("corta1"));
    assert.ok(passwordProblem("sinnumeros"));
    assert.ok(passwordProblem("12345678"));
    assert.equal(passwordProblem("Clave1234"), null);
  });

  console.log("Facturador (modo demo)");
  await check("cantidades y subtotales exactos", () => {
    assert.equal(parseQuantityMilli("1,5"), 1500);
    assert.equal(parseQuantityMilli("2.255"), 2255);
    assert.equal(parseQuantityMilli("1,2345"), null);
    assert.equal(parseQuantityMilli("-1"), null);
    assert.equal(lineSubtotalCents(1500, 33333n), 50000n); // 1,5 × 333,33 = 499,995 → 500,00
    assert.equal(lineSubtotalCents(3000, 10n), 30n);
  });

  const draftInput = (over: Partial<DraftInput> = {}): DraftInput => ({
    issueDate: today,
    recipientMode: "nuevo",
    recipientId: "",
    recipientName: "Cliente de Prueba SRL",
    docType: "CUIT",
    docNumber: "20-12345678-6",
    taxCondition: "RESPONSABLE_INSCRIPTO",
    saveRecipient: true,
    items: [
      { description: "Diseño de logo", quantity: "1", unitPrice: "150.000,50" },
      { description: "Horas de ajuste", quantity: "2,5", unitPrice: "10000" },
    ],
    ...over,
  });

  let draftId = "";
  await check("guardar borrador: el servidor calcula el total y guarda el receptor", async () => {
    const r = await saveDraft(clienteA, ana.id, draftInput());
    assert.equal(r.ok, true);
    draftId = (r as { invoiceId: string }).invoiceId;
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: draftId }, include: { items: true } });
    assert.equal(inv.amountCents, 17500050n); // 150.000,50 + 25.000,00
    assert.equal(inv.status, "BORRADOR");
    assert.equal(inv.items.length, 2);
    assert.equal(inv.recipientDocNumber, "20123456786");
    assert.equal(await prisma.invoiceRecipient.count({ where: { taxpayerId: ana.id, name: "Cliente de Prueba SRL" } }), 1);
  });
  await check("validaciones del borrador", async () => {
    const future = await saveDraft(clienteA, ana.id, draftInput({ issueDate: "2999-01-01" }));
    assert.equal(future.ok, false);
    const old = await saveDraft(clienteA, ana.id, draftInput({ issueDate: addDaysYmd(today, -11) }));
    assert.equal(old.ok, false);
    const badCuit = await saveDraft(clienteA, ana.id, draftInput({ docNumber: "20123456787" }));
    assert.ok(!badCuit.ok && badCuit.fieldErrors?.docNumber);
    const ri = await saveDraft(clienteA, ana.id, draftInput({ docType: "DNI", docNumber: "12345678" }));
    assert.ok(!ri.ok && ri.fieldErrors?.docType); // RI necesita CUIT
    const noItems = await saveDraft(clienteA, ana.id, draftInput({ items: [{ description: "", quantity: "", unitPrice: "" }] }));
    assert.ok(!noItems.ok && noItems.fieldErrors?.items);
    const badRow = await saveDraft(clienteA, ana.id, draftInput({ items: [{ description: "", quantity: "", unitPrice: "" }, { description: "X", quantity: "0", unitPrice: "abc" }] }));
    assert.ok(!badRow.ok && badRow.fieldErrors?.["item-1-quantity"] && badRow.fieldErrors?.["item-1-price"]);
  });
  await check("otro cliente no puede ver ni facturar para Ana", async () => {
    assert.equal(await getAuthorizedInvoice(clienteB, draftId), null);
    assert.equal((await saveDraft(clienteB, ana.id, draftInput())).ok, false);
    assert.equal((await emitInvoice(clienteB, draftId, "clave-ajena-123", false)).ok, false);
    assert.equal(await getAuthorizedInvoice(otherAdmin, draftId), null);
  });

  const mensualAna = async () => (await getDashboardData(ana, today)).periods.find((p) => p.key === "mensual")!.totalCents!;
  const before = await mensualAna();

  await check("doble clic: dos emisiones simultáneas con la misma clave dan un solo comprobante", async () => {
    const key = "doble-clic-0001";
    const [a, b] = await Promise.all([emitInvoice(clienteA, draftId, key, false), emitInvoice(clienteA, draftId, key, false)]);
    assert.ok(a.ok || b.ok, `${a.message} / ${b.message}`);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: draftId } });
    assert.equal(inv.status, "SIMULADO");
    assert.equal(inv.number, 1);
    assert.equal(await prisma.invoiceAttempt.count({ where: { invoiceId: draftId } }), 1);
    // Reintento con la misma clave: mismo resultado, sin numerar de nuevo.
    const again = await emitInvoice(clienteA, draftId, key, false);
    assert.equal(again.ok, true);
    assert.match(again.message, /C 00001-00000001/);
  });
  await check("misma clave con otro pedido → conflicto; otra clave → no reemite", async () => {
    const conflict = await emitInvoice(clienteA, draftId, "doble-clic-0001", true);
    assert.equal(conflict.ok, false);
    const otherKey = await emitInvoice(clienteA, draftId, "otra-clave-0002", false);
    assert.equal(otherKey.ok, false);
    assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: draftId } })).number, 1);
  });
  await check("la factura simulada suma en el tablero de la demo", async () => {
    assert.equal(await mensualAna(), before + 17500050n);
  });
  await check("la numeración sigue en orden", async () => {
    const r = await saveDraft(clienteA, ana.id, draftInput({ recipientName: "Segundo Cliente", saveRecipient: false }));
    const id2 = (r as { invoiceId: string }).invoiceId;
    assert.equal((await emitInvoice(clienteA, id2, "segunda-0001", false)).ok, true);
    assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: id2 } })).number, 2);
  });
  await check("un rechazo no suma en los totales ni consume número", async () => {
    const totalBefore = await mensualAna();
    const r = await saveDraft(clienteA, ana.id, draftInput({ saveRecipient: false }));
    const id3 = (r as { invoiceId: string }).invoiceId;
    const res = await emitInvoice(clienteA, id3, "rechazo-0001", true);
    assert.equal(res.ok, false);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: id3 } });
    assert.equal(inv.status, "RECHAZADO");
    assert.equal(inv.number, null);
    assert.equal(await mensualAna(), totalBefore);
    // Se puede copiar a un borrador nuevo para corregir.
    const copy = await duplicateAsDraft(clienteA, id3);
    assert.equal(copy.ok, true);
  });
  await check("consumidor final: desde $10.000.000 hay que identificarlo (al guardar y al emitir)", async () => {
    const cf = { docType: "SIN_IDENTIFICAR", docNumber: "", taxCondition: "CONSUMIDOR_FINAL", recipientName: "Consumidor Final", saveRecipient: false };
    const big = await saveDraft(clienteA, ana.id, draftInput({ ...cf, items: [{ description: "Obra grande", quantity: "1", unitPrice: "10000000" }] }));
    assert.ok(!big.ok && /Desde \$\s?10\.000\.000,00 ARCA exige identificar al consumidor final/.test(big.fieldErrors?.docType ?? ""), JSON.stringify(big));
    const small = await saveDraft(clienteA, ana.id, draftInput({ ...cf, items: [{ description: "Obra chica", quantity: "1", unitPrice: "9999999,99" }] }));
    assert.ok(small.ok);
    const withDni = await saveDraft(clienteA, ana.id, draftInput({ ...cf, docType: "DNI", docNumber: "30123456", items: [{ description: "Obra grande", quantity: "1", unitPrice: "10000000" }] }));
    assert.ok(withDni.ok);
    // Un borrador viejo (guardado antes de la regla) tampoco se emite.
    const smallId = (small as { invoiceId: string }).invoiceId;
    await prisma.invoice.update({ where: { id: smallId }, data: { amountCents: 10_000_000_00n } });
    const emitted = await emitInvoice(clienteA, smallId, `cf-${Date.now()}`, false);
    assert.ok(!emitted.ok && /identificar al consumidor final/.test(emitted.message));
    await deleteDraft(clienteA, smallId);
    await deleteDraft(clienteA, (withDni as { invoiceId: string }).invoiceId);
  });
  await check("solo se editan y eliminan borradores", async () => {
    assert.equal((await saveDraft(clienteA, ana.id, draftInput(), draftId)).ok, false);
    assert.equal((await deleteDraft(clienteA, draftId)).ok, false);
    const r = await saveDraft(clienteA, ana.id, draftInput({ saveRecipient: false }));
    const id4 = (r as { invoiceId: string }).invoiceId;
    assert.equal((await saveDraft(clienteA, ana.id, draftInput({ saveRecipient: false, items: [{ description: "Editado", quantity: "1", unitPrice: "100" }] }), id4)).ok, true);
    assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: id4 } })).amountCents, 10000n);
    assert.equal((await deleteDraft(clienteA, id4)).ok, true);
  });
  await check("NC1. nota de crédito simulada: anula por el total, resta en el tablero y no se repite", async () => {
    const r = await saveDraft(clienteA, ana.id, draftInput({ recipientName: "Cliente a anular", saveRecipient: false }));
    const invId = (r as { invoiceId: string }).invoiceId;
    assert.equal((await emitInvoice(clienteA, invId, `nc-fact-${Date.now()}`, false)).ok, true);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invId } });
    const withInvoice = await mensualAna();
    // Sin motivo o sin acceso: no se emite.
    assert.equal((await createCreditNote(clienteA, invId, "no", "nc-clave-corta-1")).ok, false);
    assert.equal((await createCreditNote(clienteB, invId, "Importe equivocado", "nc-ajena-0001")).ok, false);
    // Doble clic: dos pedidos a la vez con la misma clave → una sola nota de crédito.
    const key = `nc-${Date.now()}`;
    const [a, b] = await Promise.all([createCreditNote(clienteA, invId, "Importe equivocado", key), createCreditNote(clienteA, invId, "Importe equivocado", key)]);
    assert.ok(a.ok || b.ok, JSON.stringify([a, b]));
    const notes = await prisma.invoice.findMany({ where: { creditForId: invId } });
    assert.equal(notes.length, 1);
    const nc = notes[0];
    assert.equal(nc.invoiceType, "NC");
    assert.equal(nc.status, "SIMULADO");
    assert.equal(nc.number, 1); // numeración propia de las notas de crédito
    assert.equal(nc.amountCents, inv.amountCents);
    assert.equal(nc.creditReason, "Importe equivocado");
    assert.match(a.ok ? a.message : b.message, /Nota de crédito emitida en simulación: NC C 00001-00000001/);
    assert.equal(await mensualAna(), withInvoice - inv.amountCents);
    // No se anula dos veces, no se anula una nota de crédito, no se edita ni se copia.
    assert.match((await createCreditNote(clienteA, invId, "Otra vez", `nc-2-${Date.now()}`)).message, /ya está anulada con la nota de crédito NC C 00001-00000001/);
    assert.equal((await createCreditNote(clienteA, nc.id, "Anular la nota", `nc-3-${Date.now()}`)).ok, false);
    assert.equal((await duplicateAsDraft(clienteA, nc.id)).ok, false);
    const pdf = await buildInvoicePdf({ ...(await getAuthorizedInvoice(clienteA, nc.id))!, associatedText: "Factura C 00001-00000009 del 01/12/2026" });
    assert.ok(pdf.length > 1000);
  });
  await check("CT1. tarjeta de contacto ContadorIA: vCard, formato de Meta y texto de respaldo; sin número no se ofrece", async () => {
    const saved = process.env.WHATSAPP_PUBLIC_NUMBER;
    try {
      delete process.env.WHATSAPP_PUBLIC_NUMBER;
      assert.equal(contactCard(), null);
      process.env.WHATSAPP_PUBLIC_NUMBER = "+54 9 11 5555-0000";
      const card = contactCard()!;
      assert.equal(card.name, "ContadorIA");
      assert.equal(card.phoneDigits, "5491155550000");
      assert.equal(card.phoneDisplay, "+54 9 11 5555-0000");
      const vcf = contactVcf(card);
      assert.ok(vcf.startsWith("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:ContadorIA\r\n"), vcf);
      assert.ok(vcf.includes("TEL;TYPE=CELL;waid=5491155550000:+5491155550000"), vcf);
      const msg = { kind: "contact" as const, text: "Guardá este número", name: card.name, phoneDigits: card.phoneDigits };
      const payload = metaPayload("+5491100000000", msg) as { type: string; contacts: { name: { formatted_name: string }; phones: { wa_id: string }[] }[] };
      assert.equal(payload.type, "contacts");
      assert.equal(payload.contacts[0].name.formatted_name, "ContadorIA");
      assert.equal(payload.contacts[0].phones[0].wa_id, "5491155550000");
      assert.equal(fallbackText(msg), "Guardá este número");
    } finally {
      if (saved === undefined) delete process.env.WHATSAPP_PUBLIC_NUMBER;
      else process.env.WHATSAPP_PUBLIC_NUMBER = saved;
    }
  });
  await check("AR0. sin certificado de ARCA: no se ofrece la consulta y el estudio ve qué falta (sin valores)", async () => {
    // En las verificaciones no hay variables de ARCA: la consulta real no está configurada.
    if (!process.env.ARCA_PADRON_ENV) {
      assert.equal(padronEnabled(), false);
      assert.match(PADRON_NOT_CONFIGURED, /todavía no está activa/);
      assert.match(padronSetupHint() ?? "", /Falta el certificado de ARCA en el servidor. Falta ARCA_PADRON_ENV/);
    }
  });
  await check("PDF de prueba se genera", async () => {
    const inv = await getAuthorizedInvoice(clienteA, draftId);
    const bytes = await buildInvoicePdf(inv!);
    assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), "%PDF-");
    assert.ok(bytes.length > 1500);
    // Solo producción lleva el QR de ARCA; homologación no (el QR llevaría al portal de producción).
    const auth = { ...inv!, status: "AUTORIZADO", pointOfSale: 3, number: 7, cae: "75123456789012", caeDueDate: "2026-12-10" };
    const homo = await buildInvoicePdf({ ...auth, arcaEnv: "HOMOLOGACION" });
    const prod = await buildInvoicePdf({ ...auth, arcaEnv: "PRODUCCION" });
    assert.equal(Buffer.from(homo.slice(0, 5)).toString(), "%PDF-");
    assert.ok(prod.length > homo.length + 2000, "el PDF de producción incluye el QR");
    assert.ok(homo.length < bytes.length + 2000, "el PDF de homologación no lleva QR");
    assert.equal(invoicePdfFileName({ ...auth, arcaEnv: "HOMOLOGACION" }), "factura-homologacion-C-00003-00000007.pdf");
    assert.equal(invoicePdfFileName({ ...auth, arcaEnv: "PRODUCCION" }), "factura-C-00003-00000007.pdf");
  });
  await check("PDF: el ambiente sale del registro, 'Consumidor final' una sola vez y varias páginas con conceptos largos", async () => {
    assert.equal(pdfMode({ status: "AUTORIZADO", cae: "1", arcaEnv: "HOMOLOGACION" }), "HOMOLOGACION");
    assert.equal(pdfMode({ status: "AUTORIZADO", cae: "1", arcaEnv: null }), "HOMOLOGACION"); // sin dato: nunca "válida"
    assert.equal(pdfMode({ status: "AUTORIZADO", cae: "1", arcaEnv: "PRODUCCION" }), "PRODUCCION");
    assert.equal(pdfMode({ status: "SIMULADO", cae: null, arcaEnv: null }), "SIMULACION");
    assert.equal(PDF_BANNER.HOMOLOGACION, "HOMOLOGACIÓN · SIN VALIDEZ FISCAL");
    const cf = recipientLines({ recipientName: "Consumidor final", recipientDocType: "SIN_IDENTIFICAR", recipientDocNumber: null, recipientTaxCondition: "CONSUMIDOR_FINAL" });
    assert.deepEqual(cf, ["Consumidor final", "Documento: sin identificar"]);
    const ri = recipientLines({ recipientName: "Cliente SRL", recipientDocType: "CUIT", recipientDocNumber: "30707070706", recipientTaxCondition: "RESPONSABLE_INSCRIPTO" });
    assert.deepEqual(ri, ["Cliente SRL", "CUIT 30-70707070-6", "Condición frente al IVA: Responsable inscripto"]);
    const inv = (await getAuthorizedInvoice(clienteA, draftId))!;
    const long = "Servicio de consultoría contable mensual con revisión de comprobantes, conciliaciones y reuniones de seguimiento ".repeat(6);
    const items = Array.from({ length: 30 }, (_, i) => ({ description: `${i + 1}. ${long}`, quantityMilli: 1000, unitPriceCents: 100000n, subtotalCents: 100000n }));
    const many = await buildInvoicePdf({ ...inv, items, serviceFrom: "2026-12-01", serviceTo: "2026-12-31" });
    const pages = (await PDFDocument.load(many)).getPageCount();
    assert.ok(pages >= 3, `páginas: ${pages}`);
  });
  await check("al revocar el acceso, la factura deja de estar disponible", async () => {
    const access = await prisma.taxpayerAccess.findFirstOrThrow({ where: { userId: clienteA.id, taxpayerId: ana.id } });
    await revokeAccess(admin, access.id, "Prueba de revocación");
    assert.equal(await getAuthorizedInvoice(clienteA, draftId), null);
    await prisma.taxpayerAccess.update({ where: { id: access.id }, data: { status: "APROBADO" } });
  });

  console.log("Escalas y categorías");
  const year = Number(today.slice(0, 4));
  const elenaTp = await byName("Elena Paz");
  const carla = await byName("Carla Ruiz");
  const martin = await byName("Martín Gómez");

  await check("cada estudio ve solo sus escalas", async () => {
    const mine = await listScales(admin.studyId);
    const others = await listScales(otherAdmin.studyId);
    assert.equal(mine.length, 2);
    assert.ok(mine.every((s) => s.studyId === admin.studyId));
    assert.ok(others.every((s) => s.studyId === otherAdmin.studyId));
  });
  await check("la escala aplicada depende de la fecha de corte (borde de año)", async () => {
    assert.equal((await findScaleForDate(admin.studyId, `${year}-01-01`))!.name, `Escala ficticia ${year}`);
    assert.equal((await findScaleForDate(admin.studyId, `${year - 1}-12-31`))!.name, `Escala ficticia ${year - 1}`);
    assert.equal(await findScaleForDate(admin.studyId, "2019-12-31"), null);
  });
  const scaleInput = (over: Partial<ScaleInput> = {}): ScaleInput => ({
    name: "Escala de prueba",
    source: "Valores de prueba",
    status: "DEMO",
    validFrom: `${year + 1}-01-01`,
    validTo: "",
    limits: { A: "1000", B: "2000", C: "3000" },
    ...over,
  });
  await check("escala inválida: límites no crecientes, fecha imposible, validada sin fuente concreta", async () => {
    const r1 = await createScaleVersion(admin, scaleInput({ limits: { A: "2000", B: "1000" } }));
    assert.ok(!r1.ok && r1.fieldErrors?.["limit-B"]);
    const r2 = await createScaleVersion(admin, scaleInput({ status: "VALIDADA", source: "ARCA" }));
    assert.ok(!r2.ok && r2.fieldErrors?.source);
    const r3 = await createScaleVersion(admin, scaleInput({ validFrom: "2026-02-30" }));
    assert.ok(!r3.ok && r3.fieldErrors?.validFrom);
    await assert.rejects(() => createScaleVersion(clienteA, scaleInput()));
  });
  await check("una versión con fecha de fin no cierra la vigente (no deja días sin escala)", async () => {
    const r = await createScaleVersion(admin, scaleInput({ validFrom: `${year}-03-01`, validTo: `${year}-04-01` }));
    assert.ok(!r.ok && r.fieldErrors?.validFrom?.includes("dejá vacía la fecha de fin"));
    assert.equal((await findScaleForDate(admin.studyId, today))!.validTo, null);
  });
  await check("una versión nueva cierra la vigente y no se permiten superposiciones", async () => {
    const created = await createScaleVersion(admin, scaleInput());
    assert.equal(created.ok, true);
    const current = await findScaleForDate(admin.studyId, today);
    assert.equal(current!.validTo, `${year}-12-31`);
    const clash = await createScaleVersion(admin, scaleInput({ validFrom: `${year}-06-01`, validTo: `${year}-07-01` }));
    assert.ok(!clash.ok && clash.fieldErrors?.validFrom);
    // El otro estudio no se entera.
    assert.equal((await listScales(otherAdmin.studyId)).length, 2);
    assert.equal((await findScaleForDate(otherAdmin.studyId, today))!.validTo, null);
  });

  const fakeRolling = (totalCents: bigint | null, coverage: PeriodMetric["coverage"] = "COMPLETA"): PeriodMetric => ({
    key: "movil12",
    label: "Últimos 12 meses",
    description: "",
    from: "2025-11-01",
    to: "2026-10-28",
    totalCents,
    invoiceCount: 0,
    coverage,
  });
  const fakeScale: ScaleInfo = {
    id: "x",
    name: "Prueba",
    status: "DEMO",
    source: "Prueba",
    validFrom: "2020-01-01",
    validTo: null,
    limits: [
      { code: "A", annualLimitCents: 800_000_000n },
      { code: "B", annualLimitCents: 1_200_000_000n },
      { code: "C", annualLimitCents: 1_700_000_000n },
    ],
  };
  await check("margen firmado: el exceso se ve con su valor real", () => {
    const m = computeMargin("A", "2020-01-01", fakeRolling(900_000_000n), fakeScale);
    assert.ok(m.available);
    assert.equal(m.marginCents, -100_000_000n);
    assert.equal(m.percentTenths, 1125);
    assert.equal(m.level, "SUPERADO");
  });
  await check("escala ausente, categoría sin límite o datos parciales → sin margen", () => {
    assert.equal(computeMargin("A", "2020-01-01", fakeRolling(1n), null).available, false);
    assert.equal(computeMargin("K", "2020-01-01", fakeRolling(1n), fakeScale).available, false);
    assert.equal(computeMargin("A", "2020-01-01", fakeRolling(1n, "PARCIAL"), fakeScale).available, false);
    assert.equal(computeMargin(null, "2020-01-01", fakeRolling(1n), fakeScale).available, false);
  });
  await check("categoría orientativa por ingresos y sus casos insuficientes", () => {
    assert.deepEqual(suggestCategory("2020-01-01", fakeRolling(1_200_000_000n), fakeScale), { available: true, code: "B", aboveTop: false });
    assert.deepEqual(suggestCategory("2020-01-01", fakeRolling(1_200_000_001n), fakeScale), { available: true, code: "C", aboveTop: false });
    assert.deepEqual(suggestCategory("2020-01-01", fakeRolling(2_000_000_000n), fakeScale), { available: true, code: null, aboveTop: true });
    assert.equal(suggestCategory("2026-03-01", fakeRolling(1n), fakeScale).available, false); // actividad reciente
    assert.equal(suggestCategory("2020-01-01", fakeRolling(null, "SIN_DATOS"), fakeScale).available, false);
    assert.equal(suggestCategory("2020-01-01", fakeRolling(1n), null).available, false);
  });
  await check("la categoría registrada no cambia sola aunque se supere el límite", async () => {
    const data = await getDashboardData(bruno, today);
    assert.ok(data.margin.available && data.margin.level === "SUPERADO");
    assert.ok(data.category.suggestion.available && data.category.suggestion.code !== "C");
    assert.equal((await byName("Bruno Díaz")).categoryCode, "C");
  });
  await check("historial: la categoría de cada fecha (Elena E → F)", async () => {
    assert.equal((await getCategoryAt(elenaTp, today)).code, "F");
    const sevenMonthsAgo = new Date(Date.UTC(year, Number(today.slice(5, 7)) - 1 - 7, 15)).toISOString().slice(0, 10);
    assert.equal((await getCategoryAt(elenaTp, sevenMonthsAgo)).code, "E");
  });
  await check("registrar categoría: valida, guarda historial y actualiza la actual", async () => {
    assert.ok(!(await setCategory(admin, carla.id, "Z", today, "Prueba")).ok);
    assert.ok(!(await setCategory(admin, carla.id, "B", addDaysYmd(today, 1), "Prueba")).ok);
    assert.ok(!(await setCategory(admin, carla.id, "B", today, "")).ok);
    assert.ok(!(await setCategory(otherAdmin, carla.id, "B", today, "Prueba")).ok);
    await assert.rejects(() => setCategory(clienteA, carla.id, "B", today, "Prueba"));
    const r = await setCategory(admin, carla.id, "B", today, "Recategorización de prueba");
    assert.ok(r.ok, r.message);
    assert.equal((await byName("Carla Ruiz")).categoryCode, "B");
    assert.equal((await getCategoryAt(carla, addDaysYmd(today, -1))).code, "A");
    assert.ok(!(await setCategory(admin, carla.id, "B", today, "Otra vez")).ok);
  });

  console.log("Fechas límite y conciliación");
  await check("períodos a ambos lados del cambio de año y año bisiesto", () => {
    assert.deepEqual(periodRanges("2026-12-31").anual, { from: "2026-01-01", to: "2026-12-31" });
    assert.deepEqual(periodRanges("2027-01-01").mensual, { from: "2027-01-01", to: "2027-01-01" });
    assert.equal(periodRanges("2027-01-01").movil12.from, "2026-02-01");
    assert.equal(periodRanges("2027-01-01").semestral.from, "2027-01-01");
    assert.equal(periodRanges("2028-02-29").movil12.from, "2027-03-01");
  });
  for (const tp of [ana, bruno, martin]) {
    await check(`cada total del tablero coincide con sus movimientos (${tp.name})`, async () => {
      const data = await getDashboardData(tp, today);
      for (const period of data.periods) {
        const rows = (await getInvoices(tp.id, period.from, period.to)).filter((i) => isCountedInvoice(i));
        assert.equal(period.totalCents, rows.reduce((a, i) => a + signedInvoiceCents(i), 0n), period.key);
        assert.equal(period.invoiceCount, rows.length, period.key);
      }
      const chartTotal = data.chart.reduce((a, b) => a + b.totalCents, 0n);
      assert.equal(chartTotal, data.periods.find((p) => p.key === "movil12")!.totalCents);
    });
  }

  console.log("Deudas y vencimientos");
  await check("sin revisión ni datos → No disponible, nunca 'sin deuda'", async () => {
    assert.equal((await getDebtSummary(martin.id, today)).state, "SIN_DATOS");
  });
  await check("deuda informada: suma solo vencidas con importe; las próximas no suman", async () => {
    const d = await getDebtSummary(bruno.id, today);
    assert.equal(d.state, "DEUDA_INFORMADA");
    assert.equal(d.overdue.length, 3);
    assert.equal(d.overdueTotalCents, 9_780_000n);
    assert.equal(d.overdueWithoutAmount, 1);
    assert.equal(d.upcoming.length, 1);
  });
  await check("revisada sin vencimientos → sin deuda informada; pago informado → pendiente de revisión", async () => {
    assert.equal((await getDebtSummary(ana.id, today)).state, "SIN_DEUDA_INFORMADA");
    assert.equal((await getDebtSummary(carla.id, today)).state, "SIN_DEUDA_INFORMADA");
    assert.equal((await getDebtSummary(elenaTp.id, today)).state, "PENDIENTE_REVISION");
  });
  await check("un vencimiento de hoy no es deuda vencida; al día siguiente sí", async () => {
    const due = (await getDebtSummary(ana.id, today)).upcoming[0].dueDate;
    assert.equal((await getDebtSummary(ana.id, due)).overdue.length, 0);
    assert.equal((await getDebtSummary(ana.id, addDaysYmd(due, 1))).overdue.length, 1);
  });
  await check("cargar vencimientos: validaciones y aislamiento", async () => {
    const bad = await createObligation(admin, martin.id, { concept: "X", period: "2026-13", dueDate: "2026-02-30", amount: "-5" });
    assert.ok(!bad.ok && bad.fieldErrors?.period && bad.fieldErrors?.dueDate && bad.fieldErrors?.amount && bad.fieldErrors?.concept);
    const input = { concept: "Cuota mensual", period: today.slice(0, 7), dueDate: addDaysYmd(today, -1), amount: "" };
    assert.ok(!(await createObligation(otherAdmin, martin.id, input)).ok);
    await assert.rejects(() => createObligation(clienteA, martin.id, input));
    assert.ok((await createObligation(admin, martin.id, input)).ok);
    // Hay un vencimiento pero ninguna revisión: queda pendiente de revisión, no "sin deuda".
    assert.equal((await getDebtSummary(martin.id, today)).state, "PENDIENTE_REVISION");
  });
  await check("verificar un pago exige evidencia y lo saca de la deuda", async () => {
    const target = (await getDebtSummary(bruno.id, today)).overdue[0];
    assert.ok(!(await updateObligationStatus(admin, target.id, "PAGO_VERIFICADO", "")).ok);
    assert.ok(!(await updateObligationStatus(otherAdmin, target.id, "PAGO_VERIFICADO", "Comprobante")).ok);
    assert.ok((await updateObligationStatus(admin, target.id, "PAGO_VERIFICADO", "Comprobante revisado")).ok);
    const d = await getDebtSummary(bruno.id, today);
    assert.equal(d.overdue.length, 2);
    assert.equal(d.overdueTotalCents, 4_890_000n);
  });

  console.log("Archivos");
  const pdfBytes = (text = "demo") => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const pdfFile = (name = "comprobante.pdf", text?: string): UploadFile => ({ name, type: "application/pdf", bytes: pdfBytes(text) });

  await check("se aceptan PDF, PNG y JPG válidos", () => {
    assert.ok(checkFile(pdfFile()).ok);
    assert.ok(checkFile({ name: "foto.png", type: "image/png", bytes: pngBytes }).ok);
    assert.ok(checkFile({ name: "foto.JPG", type: "", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]) }).ok);
  });
  await check("se rechazan HTML disfrazado, tipo o extensión que no coinciden, vacío y más de 10 MB", () => {
    const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    assert.ok(!checkFile({ name: "factura.pdf", type: "application/pdf", bytes: html }).ok);
    assert.ok(!checkFile({ name: "pagina.html", type: "text/html", bytes: html }).ok);
    assert.ok(!checkFile({ name: "foto.pdf", type: "application/pdf", bytes: pngBytes }).ok);
    assert.ok(!checkFile({ name: "comprobante.pdf", type: "text/html", bytes: pdfBytes() }).ok);
    assert.ok(!checkFile({ name: "vacio.pdf", type: "application/pdf", bytes: new Uint8Array() }).ok);
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    big.set(pdfBytes());
    assert.ok(!checkFile({ name: "grande.pdf", type: "application/pdf", bytes: big }).ok);
    assert.ok(!checkFiles([pdfFile(), pdfFile(), pdfFile(), pdfFile()]).ok);
    assert.equal(cleanFileName("..\\..\\C:/temp/<x>.pdf"), "x.pdf");
  });
  await check("los archivos sobreviven a un reinicio (otra instancia lee lo mismo) y la clave no sale de la carpeta", async () => {
    const checked = checkFile(pdfFile("x.pdf", "persistencia"));
    assert.ok(checked.ok);
    const [stored] = await storeFiles([checked.file]);
    const again = new LocalFileStorage(storageDir);
    const bytes = await again.get(stored.storageKey);
    assert.ok(bytes && Buffer.from(bytes).equals(Buffer.from(pdfBytes("persistencia"))));
    assert.equal(createHash("sha256").update(bytes!).digest("hex"), stored.sha256);
    await assert.rejects(() => again.get("../../prisma/verify"));
    await again.remove(stored.storageKey);
    assert.equal(await again.get(stored.storageKey), null);
  });

  console.log("Solicitudes, notas internas y documentos");
  const contadora = await asCurrentUser("contadora@contadorsmart.local");
  const SECRET = "NOTA-INTERNA-NO-VISIBLE-123";
  let requestId = "";
  await check("crear solicitud: validaciones y solo para contribuyentes habilitados", async () => {
    const bad = await createRequest(clienteB, { taxpayerId: bruno.id, topic: "PAGO", subject: "x", body: "" }, [], origin);
    assert.ok(!bad.ok && bad.fieldErrors?.topic && bad.fieldErrors?.subject && bad.fieldErrors?.body);
    const foreign = await createRequest(clienteB, { taxpayerId: ana.id, topic: "OTRO", subject: "Consulta", body: "Hola" }, [], origin);
    assert.ok(!foreign.ok && foreign.fieldErrors?.taxpayerId);
    const html = { name: "a.pdf", type: "application/pdf", bytes: new TextEncoder().encode("<html>") };
    const badFile = await createRequest(clienteB, { taxpayerId: bruno.id, topic: "OTRO", subject: "Consulta", body: "Hola" }, [html], origin);
    assert.ok(!badFile.ok && badFile.fieldErrors?.files);
  });
  await check("recorrido cliente → estudio → cliente", async () => {
    const before = await prisma.document.count();
    const created = await createRequest(
      clienteB,
      { taxpayerId: bruno.id, topic: "FACTURACION", subject: "Factura a un cliente del exterior", body: "¿Cómo la hago?" },
      [pdfFile("presupuesto.pdf")],
      origin,
    );
    assert.ok(created.ok, created.message);
    requestId = created.requestId;
    assert.equal(await prisma.document.count(), before + 1);
    // Avisa al estudio.
    assert.ok(await prisma.outboxEmail.findFirst({ where: { to: "admin@contadorsmart.local", subject: { contains: "Factura a un cliente del exterior" } } }));

    // El estudio la ve en su bandeja, la asigna y deja una nota interna con un adjunto interno.
    const inbox = await listInbox(admin, { assigned: "sin" });
    assert.ok(inbox.rows.some((r) => r.id === requestId));
    assert.ok((await updateRequest(admin, requestId, { status: "EN_CURSO", priority: "NORMAL", assignedToId: contadora.id }, origin)).ok);
    assert.ok((await listInbox(contadora, { assigned: "mias" })).rows.some((r) => r.id === requestId));
    const note = await addMessage(contadora, requestId, { body: `Revisar condición frente al IVA. ${SECRET}`, visibility: "INTERNA" }, [pdfFile("interno.pdf")], origin);
    assert.ok(note.ok, note.message);
    const reply = await addMessage(contadora, requestId, { body: "¿Me pasás el CUIT del cliente?", visibility: "PUBLICA", newStatus: "ESPERANDO_CLIENTE" }, [], origin);
    assert.ok(reply.ok, reply.message);

    // El cliente ve la respuesta y el estado, nunca la nota interna ni su adjunto.
    const seen = await getRequestForUser(clienteB, requestId);
    assert.ok(seen);
    assert.equal(seen.status, "ESPERANDO_CLIENTE");
    assert.equal(seen.messages.length, 2);
    assert.ok(seen.messages.every((m) => m.visibility === "PUBLICA"));
    assert.ok(!JSON.stringify(seen).includes(SECRET));
    assert.ok(!JSON.stringify(seen).includes("interno.pdf"));
    const staffView = await getRequestForUser(admin, requestId);
    assert.equal(staffView!.messages.length, 3);

    // El cliente responde: vuelve a "En curso" y avisa a la persona asignada.
    assert.ok((await addMessage(clienteB, requestId, { body: "Es 30-00000007-4", visibility: "PUBLICA" }, [], origin)).ok);
    assert.equal((await getRequestForUser(clienteB, requestId))!.status, "EN_CURSO");
    assert.ok(await prisma.outboxEmail.findFirst({ where: { to: "contadora@contadorsmart.local", subject: { contains: "Nuevo mensaje del cliente" } } }));

    // El estudio la resuelve y el cliente lo ve.
    assert.ok((await updateRequest(contadora, requestId, { status: "RESUELTA", priority: "NORMAL", assignedToId: contadora.id }, origin)).ok);
    assert.equal((await getRequestForUser(clienteB, requestId))!.status, "RESUELTA");
  });
  await check("los correos al cliente no incluyen notas internas ni el texto de los mensajes", async () => {
    const toClient = await prisma.outboxEmail.findMany({ where: { to: "cliente.b@contadorsmart.local" } });
    assert.ok(toClient.some((m) => m.subject.includes("Respuesta del estudio")));
    assert.ok(toClient.every((m) => !m.body.includes(SECRET) && !m.body.includes("CUIT del cliente")));
    assert.ok(!(await prisma.outboxEmail.findFirst({ where: { body: { contains: SECRET } } })));
  });
  await check("el cliente no puede escribir notas internas ni cambiar el estado", async () => {
    const r = await addMessage(clienteB, requestId, { body: "hola", visibility: "INTERNA" }, [], origin);
    assert.equal(r.ok, false);
    await assert.rejects(() => updateRequest(clienteB, requestId, { status: "ABIERTA", priority: "NORMAL", assignedToId: "" }, origin));
    await assert.rejects(() => listInbox(clienteB, {}));
  });
  await check("acceso cruzado a solicitudes: otro cliente y otro estudio son rechazados", async () => {
    assert.equal(await getRequestForUser(clienteA, requestId), null);
    assert.equal((await addMessage(clienteA, requestId, { body: "hola", visibility: "PUBLICA" }, [], origin)).ok, false);
    assert.equal(await getRequestForUser(otherAdmin, requestId), null);
    assert.equal((await updateRequest(otherAdmin, requestId, { status: "ABIERTA", priority: "NORMAL", assignedToId: "" }, origin)).ok, false);
    assert.ok(!(await listRequestsForUser(clienteA, { view: "todas" })).some((r) => r.id === requestId));
  });
  await check("solo se asigna a personal activo del mismo estudio", async () => {
    const bad1 = await updateRequest(admin, requestId, { status: "RESUELTA", priority: "NORMAL", assignedToId: clienteB.id }, origin);
    const bad2 = await updateRequest(admin, requestId, { status: "RESUELTA", priority: "NORMAL", assignedToId: otherAdmin.id }, origin);
    assert.ok(!bad1.ok && bad1.fieldErrors?.assignedToId);
    assert.ok(!bad2.ok && bad2.fieldErrors?.assignedToId);
  });
  await check("documentos: el cliente no descarga internos ni ajenos; otro estudio tampoco", async () => {
    const docs = await prisma.document.findMany({ where: { message: { requestId } }, include: { message: true } });
    const publicDoc = docs.find((d) => d.message!.visibility === "PUBLICA")!;
    const internalDoc = docs.find((d) => d.message!.visibility === "INTERNA")!;
    assert.equal(internalDoc.visibility, "INTERNO");
    assert.ok(await getAuthorizedDocument(clienteB, publicDoc.id));
    assert.equal(await getAuthorizedDocument(clienteB, internalDoc.id), null);
    assert.equal(await getAuthorizedDocument(clienteA, publicDoc.id), null);
    assert.equal(await getAuthorizedDocument(otherAdmin, publicDoc.id), null);
    assert.ok(await getAuthorizedDocument(admin, internalDoc.id));
    const bytes = await readDocumentBytes((await getAuthorizedDocument(clienteB, publicDoc.id))!);
    assert.equal(Buffer.from(bytes!).subarray(0, 5).toString(), "%PDF-");
    // Un adjunto de una nota interna no se puede compartir.
    assert.equal((await setDocumentVisibility(admin, internalDoc.id, "CLIENTE")).ok, false);
    // Interno sembrado de Martín: cliente.a no lo ve ni en la lista ni por URL.
    const martinInternal = await prisma.document.findFirstOrThrow({ where: { taxpayerId: martin.id, visibility: "INTERNO" } });
    assert.equal(await getAuthorizedDocument(clienteA, martinInternal.id), null);
    assert.ok(!(await listDocuments(clienteA, {})).some((d) => d.id === martinInternal.id));
    assert.ok((await listDocuments(admin, {})).some((d) => d.id === martinInternal.id));
  });
  await check("al revocar el acceso, la descarga se rechaza aunque se conserve la URL", async () => {
    const doc = await prisma.document.findFirstOrThrow({ where: { taxpayerId: bruno.id, visibility: "CLIENTE", messageId: null } });
    assert.ok(await getAuthorizedDocument(clienteB, doc.id));
    const access = await prisma.taxpayerAccess.findFirstOrThrow({ where: { userId: clienteB.id, taxpayerId: bruno.id } });
    await revokeAccess(admin, access.id, "Prueba de revocación de documentos");
    assert.equal(await getAuthorizedDocument(clienteB, doc.id), null);
    assert.equal(await getRequestForUser(clienteB, requestId), null);
    await prisma.taxpayerAccess.update({ where: { id: access.id }, data: { status: "APROBADO" } });
  });
  await check("carga del estudio: validaciones, visibilidad y auditoría", async () => {
    const bad = await uploadTaxpayerDocuments(admin, ana.id, [], { category: "X", visibility: "TODOS", note: "" });
    assert.ok(!bad.ok && bad.fieldErrors?.files && bad.fieldErrors?.category && bad.fieldErrors?.visibility);
    assert.ok(!(await uploadTaxpayerDocuments(otherAdmin, ana.id, [pdfFile()], { category: "OTRO", visibility: "CLIENTE", note: "" })).ok);
    await assert.rejects(() => uploadTaxpayerDocuments(clienteA, ana.id, [pdfFile()], { category: "OTRO", visibility: "CLIENTE", note: "" }));
    const ok = await uploadTaxpayerDocuments(admin, ana.id, [pdfFile("interno-ana.pdf")], { category: "OTRO", visibility: "INTERNO", note: "" });
    assert.ok(ok.ok, ok.message);
    const doc = await prisma.document.findFirstOrThrow({ where: { taxpayerId: ana.id, fileName: "interno-ana.pdf" } });
    assert.equal(await getAuthorizedDocument(clienteA, doc.id), null);
    assert.ok((await setDocumentVisibility(admin, doc.id, "CLIENTE")).ok);
    assert.ok(await getAuthorizedDocument(clienteA, doc.id));
    assert.ok(await prisma.auditEvent.findFirst({ where: { action: "DOCUMENT_VISIBILITY", entityId: doc.id } }));
  });
  await check("si el archivo guardado cambia, la descarga se detiene (hash)", async () => {
    const doc = await prisma.document.findFirstOrThrow({ where: { taxpayerId: ana.id, fileName: "interno-ana.pdf" } });
    await assert.rejects(() => readDocumentBytes({ storageKey: doc.storageKey, sha256: "0".repeat(64) }));
  });
  await check("informar un pago: adjunto obligatorio, pasa a 'pago informado' y no se informa dos veces", async () => {
    const target = (await getDebtSummary(bruno.id, today)).overdue[0];
    assert.ok(!(await informPayment(clienteB, target.id, "", [], origin)).ok);
    assert.ok(!(await informPayment(clienteA, target.id, "", [pdfFile()], origin)).ok);
    const r = await informPayment(clienteB, target.id, "Pagué ayer", [pdfFile("pago.pdf")], origin);
    assert.ok(r.ok, r.message);
    const ob = await prisma.obligation.findUniqueOrThrow({ where: { id: target.id } });
    assert.equal(ob.status, "PAGO_INFORMADO");
    const req = await getRequestForUser(admin, r.requestId);
    assert.equal(req!.topic, "PAGO");
    assert.equal(req!.obligation!.id, target.id);
    assert.equal(req!.messages[0].documents.length, 1);
    assert.equal((await prisma.document.findFirstOrThrow({ where: { obligationId: target.id } })).category, "COMPROBANTE_PAGO");
    assert.ok(!(await informPayment(clienteB, target.id, "", [pdfFile()], origin)).ok);
    // Informado no es pagado: sale de la deuda vencida pero el estado queda pendiente de revisión hasta verificarlo.
    const d = await getDebtSummary(bruno.id, today);
    assert.ok(d.paymentInformed.some((o) => o.id === target.id));
  });
  await check("los avisos y servicios aceptan otro canal sin construirlo (campo channel)", async () => {
    const r = await createRequest(clienteA, { taxpayerId: ana.id, topic: "OTRO", subject: "Prueba de canal", body: "Hola", channel: "PRUEBA" }, [], origin);
    assert.ok(r.ok);
    const stored = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.requestId }, include: { messages: true } });
    assert.equal(stored.channel, "PRUEBA");
    assert.equal(stored.messages[0].channel, "PRUEBA");
  });
  await check("datos de demo: Bruno con deuda y solicitud nueva sin asignar; Ana con constancia compartida", async () => {
    const brunoOpen = await prisma.serviceRequest.findFirst({ where: { taxpayerId: bruno.id, status: "ABIERTA", assignedToId: null } });
    assert.ok(brunoOpen);
    const constancia = await prisma.document.findFirstOrThrow({ where: { taxpayerId: ana.id, category: "CONSTANCIA" } });
    assert.ok(await getAuthorizedDocument(clienteA, constancia.id));
    const bytes = await readDocumentBytes(constancia);
    assert.equal(Buffer.from(bytes!).subarray(0, 5).toString(), "%PDF-");
  });

  console.log("Sesión firmada (demo en Vercel)");
  await check("la firma valida, rechaza alteraciones, otro secreto y vencimientos", () => {
    const claims = { uid: "u1", exp: Date.now() + 60_000, pwv: passwordVersion("hash-1") };
    const token = signSession(claims, "secreto-a");
    assert.deepEqual(readSession(token, "secreto-a"), claims);
    assert.equal(readSession(token, "secreto-b"), null);
    const [body, mac] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...claims, uid: "admin" })).toString("base64url");
    assert.equal(readSession(`${forged}.${mac}`, "secreto-a"), null);
    assert.equal(readSession(`${body}.${mac}x`, "secreto-a"), null);
    assert.equal(readSession(token, "secreto-a", claims.exp + 1), null);
    assert.equal(readSession("basura", "secreto-a"), null);
    assert.equal(readSession(token, ""), null);
    assert.notEqual(passwordVersion("hash-1"), passwordVersion("hash-2"));
  });

  console.log("Bot de WhatsApp (botones y listas, mismos servicios que la web)");
  const botOrigin = "http://localhost:3000";
  const NUEVO = "+5491155550003";
  const ANA_WA = "+5491155550001"; // vinculado en el seed (cliente.a)
  const BRUNO_WA = "+5491155550002"; // cliente.b, sin vincular
  let botSeq = 0;
  const lastReplies = new Map<string, BotMessage[]>();
  const render = (msgs: BotMessage[]) =>
    msgs.map((m) => (m.kind === "text" ? m.text : `${m.text}\n${choicesOf(m).map((c) => `[${c.title}]`).join(" ")}`)).join("\n");
  type BotOpts = { id?: string; fault?: "antes" | "despues"; transport?: MessagingTransport };
  const send = async (address: string, input: { text?: string; choiceId?: string; uploadId?: string; uploadError?: string }, opts: BotOpts = {}) => {
    const outcome = await receiveInbound(
      {
        provider: "SIMULADOR",
        providerId: opts.id ?? `verify-${Date.now()}-${botSeq++}`,
        rawAddress: address.replace("+", ""),
        text: input.text ?? "",
        choiceId: input.choiceId ?? null,
        uploadId: input.uploadId ?? null,
        uploadError: input.uploadError ?? null,
      },
      { transport: opts.transport ?? simulatorTransport, origin: botOrigin, fault: opts.fault },
    );
    const replies = outcome.status === "procesado" ? outcome.replies : [];
    if (replies.length) lastReplies.set(address, replies);
    return { outcome, replies, text: render(replies) };
  };
  const say = (address: string, text: string, opts: BotOpts = {}) => send(address, { text }, opts);
  /** Busca la opción en el último mensaje con opciones (o en los anteriores de la misma respuesta). */
  const choice = (address: string, title: string | RegExp) => {
    for (const m of [...(lastReplies.get(address) ?? [])].reverse()) {
      for (const c of choicesOf(m)) if (typeof title === "string" ? c.title === title || c.title.startsWith(title) : title.test(c.title)) return c;
    }
    throw new Error(`No hay una opción "${title}" en:\n${render(lastReplies.get(address) ?? [])}`);
  };
  const hasChoice = (address: string, title: string) => {
    try {
      choice(address, title);
      return true;
    } catch {
      return false;
    }
  };
  const tap = (address: string, title: string | RegExp, opts: BotOpts = {}) => {
    const c = choice(address, title);
    return send(address, { text: c.title, choiceId: c.id }, opts);
  };
  const sendFile = async (address: string, file: UploadFile) => {
    const saved = await saveBotUpload(address, { name: file.name, mimeType: file.type, bytes: file.bytes });
    return saved.ok ? send(address, { uploadId: saved.id }) : send(address, { uploadError: saved.message });
  };
  /** Elige el motivo; si ya hay una abierta del mismo motivo, crea una nueva igual (como lo haría la persona). */
  const pickTopic = async (address: string, label: string) => {
    const r = await tap(address, label);
    return /Ya tenés una solicitud abierta/.test(r.text) ? tap(address, "Crear una nueva") : r;
  };
  /** Menú → elegir un contribuyente (para Ana, que tiene varios). */
  const useTaxpayer = async (address: string, name: string) => {
    const menu = await say(address, "menu");
    if (hasChoice(address, name) && /¿Qué contribuyente/.test(menu.text)) return tap(address, name);
    if (menu.text.includes(`Estás consultando ${name}`)) return menu;
    await tap(address, "Cambiar contribuyente");
    return tap(address, name);
  };
  const conv = async (address: string) =>
    JSON.parse((await prisma.botConversation.findUniqueOrThrow({ where: { channel_address: { channel: "WHATSAPP", address } } })).state) as {
      flow: string | null;
      step: string | null;
      token: string;
      options: Record<string, { a: string; v?: string }>;
    };
  const botUser = async (email: string) => asCurrentUser(email);
  const newWaEmail = "wa.nuevo@ejemplo.com";

  await check("1. alta iniciada en el bot con botones: enlace seguro, sin datos fiscales; pendiente puede consultar al estudio", async () => {
    const hello = await say(NUEVO, "hola");
    assert.match(hello.text, /¿Cómo querés empezar\?/);
    for (const t of ["Ya tengo cuenta", "Quiero registrarme", "Conocer el servicio"]) assert.ok(hasChoice(NUEVO, t), t);
    assert.match((await tap(NUEVO, "Conocer el servicio")).text, /con ARCA si tu CUIT ya está habilitado/);
    // "Quiero registrarme" ofrece el alta por chat; acá se prueba la alternativa por la web.
    assert.match((await tap(NUEVO, "Quiero registrarme")).text, /Te creo la cuenta acá mismo/);
    const alta = await tap(NUEVO, "Prefiero la web");
    assert.match(alta.text, /\/registro/);
    assert.match(alta.text, /Nunca te vamos a pedir tu clave fiscal/);
    const token = alta.text.match(/vincular\?t=([\w-]+)/)![1];
    // La persona crea la cuenta en la web, confirma el correo y pide asociarse a un CUIT que ya es de otro cliente
    // del estudio: ese caso sí queda pendiente de revisión.
    assert.ok((await registerUser({ name: "Persona WhatsApp", email: newWaEmail, phone: "+54 11 5555-0003", password: "Clave1234" }, botOrigin)).ok);
    assert.equal(await verifyEmail(await lastLink(newWaEmail, "/verificar")), true);
    const persona = await botUser(newWaEmail);
    const pendingReq = await requestAssociation(persona, { cuit: elena.cuit, name: "Persona WhatsApp", activity: "Servicios", category: "", startDate: "2024-01-01" });
    assert.ok(pendingReq.ok && !pendingReq.approved);
    const linked = await consumeBotInvite(persona, token);
    assert.ok(linked.ok, linked.message);
    assert.equal((await consumeBotInvite(persona, token)).ok, false); // un solo uso
    // Pendiente: solo estado, corregir (en la web) y consultar al estudio. Nada fiscal.
    const pending = await say(NUEVO, "hola");
    assert.match(pending.text, /pendiente de revisión/);
    assert.ok(!/Mi resumen|Facturación/.test(pending.text));
    assert.match((await tap(NUEVO, "Ver estado")).text, /Persona WhatsApp: pendiente de revisión del estudio/);
    await tap(NUEVO, "Consultar al estudio");
    await say(NUEVO, "¿Cuándo aprueban mi alta?");
    assert.match((await tap(NUEVO, "Enviar al estudio")).text, /quedó enviada al estudio/);
    const alta2 = await prisma.serviceRequest.findFirstOrThrow({ where: { createdById: persona.id }, orderBy: { createdAt: "desc" } });
    assert.equal(alta2.topic, "ALTA");
    assert.equal(alta2.taxpayerId, null);
    assert.equal(alta2.channel, "WHATSAPP");
    assert.ok((await listInbox(admin, {})).rows.some((r) => r.id === alta2.id));
    // La puede ver ella, nadie más.
    assert.ok(await getRequestForUser(persona, alta2.id));
    assert.equal(await getRequestForUser(clienteA, alta2.id), null);
  });
  await check("2. con un CUIT nuevo el acceso es inmediato → menú completo; un usuario sin vincular no ve nada", async () => {
    const persona = await botUser(newWaEmail);
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: persona.id, status: "PENDIENTE" } });
    assert.ok((await rejectRequest(admin, req.id, "No es titular de ese CUIT")).ok);
    assert.match((await prisma.outboundMessage.findFirstOrThrow({ where: { address: NUEVO, kind: "AVISO" }, orderBy: { createdAt: "desc" } })).body, /no aprobó tu solicitud/);
    const own = await requestAssociation(persona, { cuit: "20-33445566-2", name: "Persona WhatsApp", activity: "Servicios", category: "B", startDate: "2024-01-01" });
    assert.ok(own.ok && own.approved);
    const menu = await say(NUEVO, "menu");
    for (const t of ["Mi resumen", "Facturación", "Categoría y límites", "Deudas y vencimientos", "Documentos", "Mi estudio", "Mi cuenta"]) {
      assert.ok(hasChoice(NUEVO, t), t);
    }
    assert.ok(!hasChoice(NUEVO, "Cambiar contribuyente")); // tiene uno solo
    // Un solo toque: el mes actual, sin falsos ceros.
    assert.match((await tap(NUEVO, "Mi resumen")).text, /Mi resumen de Persona WhatsApp · [a-z]+ \d{4}[\s\S]*No hay información disponible para este período/);
    const guest = await say(BRUNO_WA, "hola");
    assert.match(guest.text, /¿Cómo querés empezar\?/);
    assert.ok(!guest.text.includes("Bruno Díaz"));
  });
  await check("3. usuario web existente: vincula con código de un solo uso, sin duplicar la cuenta", async () => {
    const users = await prisma.user.count();
    const { code } = await createWebLinkCode(clienteB);
    const r = await say(BRUNO_WA, code);
    assert.match(r.text, /vinculamos este WhatsApp/);
    assert.equal(await prisma.user.count(), users);
    assert.equal((await getActiveLink(BRUNO_WA))!.userId, clienteB.id);
    assert.match((await tap(BRUNO_WA, "Ver opciones")).text, /Estás consultando Bruno Díaz/);
  });
  await check("4. CUIT conocido sin autorización: ni acceso ni revelación", async () => {
    const persona = await botUser(newWaEmail);
    const r = await requestAssociation(persona, { cuit: "27-00000001-4", name: "Ana", activity: "Diseño", category: "", startDate: "2024-01-01" });
    assert.ok(r.ok);
    assert.ok(!r.message.includes("Ana Gómez"));
    assert.ok(!(await say(NUEVO, "menu")).text.includes("Ana Gómez"));
    assert.ok(!(await tap(NUEVO, "Mi resumen")).text.includes("Ana Gómez"));
  });
  await check("5. cliente A no puede consultar a B aunque se fuerce el contribuyente guardado", async () => {
    await say(ANA_WA, "hola");
    await prisma.botConversation.update({ where: { channel_address: { channel: "WHATSAPP", address: ANA_WA } }, data: { taxpayerId: bruno.id } });
    const r = await say(ANA_WA, "menu");
    assert.ok(!r.text.includes("Bruno"), r.text);
    assert.match(r.text, /¿Qué contribuyente querés consultar\?/);
  });
  await check("6. otro estudio o un cliente no pueden desvincular ni listar vínculos ajenos", async () => {
    const link = await getActiveLink(BRUNO_WA);
    assert.equal((await unlinkChannel(otherAdmin, link!.id, "x")).ok, false);
    assert.equal((await unlinkChannel(clienteA, link!.id, "x")).ok, false);
    await assert.rejects(() => listStudyLinks(clienteA));
  });
  await check("7. código incorrecto, vencido o reutilizado: rechazo; muchos intentos bloquean", async () => {
    const OTRO = "+5491155550004";
    assert.match((await say(OTRO, "000000")).text, /no es válido/);
    const { code } = await createWebLinkCode(await botUser(newWaEmail));
    await prisma.linkCode.updateMany({ where: { userId: (await botUser(newWaEmail)).id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.match((await say(OTRO, code)).text, /venció/);
    for (let i = 0; i < 4; i++) await say(OTRO, "123456");
    assert.match((await say(OTRO, "654321")).text, /demasiados intentos/);
    assert.equal(await getActiveLink(OTRO), null);
  });
  await check("8. evento duplicado y simultáneo, y doble toque del botón: una sola solicitud", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Nueva consulta");
    await pickTopic(ANA_WA, "Otra consulta");
    await say(ANA_WA, "Consulta por WhatsApp duplicada");
    await tap(ANA_WA, "Sin adjunto");
    const send1 = choice(ANA_WA, "Enviar al estudio");
    const before = await prisma.serviceRequest.count();
    const id = "verify-duplicado-1";
    const input = { provider: "SIMULADOR" as const, providerId: id, rawAddress: ANA_WA.replace("+", ""), text: send1.title, choiceId: send1.id };
    const opts = { transport: simulatorTransport, origin: botOrigin };
    const results = await Promise.all([receiveInbound(input, opts), receiveInbound(input, opts), receiveInbound(input, opts)]);
    assert.equal(results.filter((r) => r.status === "procesado").length, 1);
    assert.equal(results.filter((r) => r.status === "duplicado").length, 2);
    assert.equal(await prisma.serviceRequest.count(), before + 1);
    // Doble toque: el mismo botón con otro id de mensaje ya no está vigente.
    const again = await send(ANA_WA, { text: send1.title, choiceId: send1.id });
    assert.match(again.text, /ya no está vigente/);
    assert.equal(await prisma.serviceRequest.count(), before + 1);
    const created = await prisma.serviceRequest.findFirstOrThrow({ where: { subject: { contains: "Consulta por WhatsApp duplicada" } } });
    assert.equal(created.channel, "WHATSAPP");
    assert.equal(created.taxpayerId, ana.id);
  });
  await check("9. la conversación sobrevive a un reinicio (estado en la base) y se puede cancelar", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Nueva consulta");
    await pickTopic(ANA_WA, "Facturación");
    const state = await conv(ANA_WA);
    assert.equal(state.flow, "solicitud");
    assert.equal(state.step, "s.cuerpo");
    // Un proceso nuevo solo tiene la base: el paso sigue donde estaba.
    assert.match((await say(ANA_WA, "Texto después del reinicio")).text, /¿Querés adjuntar un archivo/);
    assert.match((await say(ANA_WA, "cancelar")).text, /cancelamos/);
    assert.equal((await conv(ANA_WA)).flow, null);
  });
  await check("10. revocar en medio de la conversación, suspender o desvincular corta el acceso en la operación siguiente", async () => {
    await say(BRUNO_WA, "menu");
    await tap(BRUNO_WA, "Deudas y vencimientos");
    const access = await prisma.taxpayerAccess.findFirstOrThrow({ where: { userId: clienteB.id, taxpayerId: bruno.id } });
    await revokeAccess(admin, access.id, "Prueba de revocación por WhatsApp");
    const after = await tap(BRUNO_WA, "Deudas registradas");
    assert.ok(!after.text.includes("Bruno Díaz"), after.text);
    assert.match(after.text, /no tiene contribuyentes habilitados|pendiente de revisión/);
    await prisma.taxpayerAccess.update({ where: { id: access.id }, data: { status: "APROBADO" } });
    await setUserActive(admin, clienteB.id, false);
    assert.match((await say(BRUNO_WA, "menu")).text, /no está disponible/);
    await setUserActive(admin, clienteB.id, true);
    const link = await getActiveLink(BRUNO_WA);
    assert.ok((await unlinkChannel(admin, link!.id, "Prueba")).ok);
    const guest = await say(BRUNO_WA, "menu");
    assert.ok(!guest.text.includes("Bruno Díaz"));
    assert.match(guest.text, /¿Cómo querés empezar\?/);
  });
  await check("11. el bot muestra los mismos números que el tablero", async () => {
    const data = await getDashboardData(ana, todayAR());
    for (const [label, key] of [["Este mes", "mensual"], ["Este año", "anual"]] as const) {
      await useTaxpayer(ANA_WA, "Ana Gómez");
      let r = await tap(ANA_WA, "Mi resumen"); // abre directo el mes actual
      if (label !== "Este mes") {
        await tap(ANA_WA, "Cambiar período");
        r = await tap(ANA_WA, label);
      }
      const period = data.periods.find((p) => p.key === key)!;
      if (period.totalCents !== null) assert.ok(r.text.includes(formatARS(period.totalCents)), `${key}: ${r.text}`);
    }
    await say(ANA_WA, "menu");
    const m = await tap(ANA_WA, "Categoría y límites");
    if (data.margin.available) assert.ok(m.text.includes(formatARS(data.margin.limitCents)));
    const rolling = data.periods.find((p) => p.key === "movil12")!;
    if (rolling.totalCents !== null) assert.ok(m.text.includes(formatARS(rolling.totalCents)));
    assert.match(m.text, /la recategorización oficial es semestral/);
  });
  const SECRET_WA = "NOTA-INTERNA-WHATSAPP-77";
  await check("12. solicitud desde el bot → respuesta en el backoffice → aviso → el cliente la lee por el bot", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Nueva consulta");
    await pickTopic(ANA_WA, "Documentación");
    await say(ANA_WA, "Pedido de constancia por WhatsApp");
    await tap(ANA_WA, "Sin adjunto");
    await tap(ANA_WA, "Enviar al estudio");
    const req = await prisma.serviceRequest.findFirstOrThrow({ where: { subject: { contains: "Pedido de constancia por WhatsApp" } } });
    assert.equal(req.channel, "WHATSAPP");
    assert.ok((await listInbox(admin, { assigned: "sin" })).rows.some((r) => r.id === req.id));
    assert.ok((await addMessage(admin, req.id, { body: `Revisar padrón. ${SECRET_WA}`, visibility: "INTERNA" }, [], botOrigin)).ok);
    assert.ok((await addMessage(admin, req.id, { body: "Te la mandamos hoy por la web.", visibility: "PUBLICA" }, [], botOrigin)).ok);
    const notice = await prisma.outboundMessage.findFirstOrThrow({ where: { requestId: req.id, kind: "AVISO" } });
    assert.equal(notice.status, "SIMULADO");
    assert.ok(notice.body.includes(requestCode(req.id)));
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Ver mis solicitudes");
    const detail = await tap(ANA_WA, "Pedido de constancia");
    assert.match(detail.text, /Te la mandamos hoy por la web/);
    assert.ok(!detail.text.includes(SECRET_WA));
    assert.ok(!(await tap(ANA_WA, "Ver conversación")).text.includes(SECRET_WA));
  });
  await check("13. una nota interna nunca llega al bot ni a un mensaje saliente", async () => {
    assert.ok(!(await prisma.outboundMessage.findFirst({ where: { OR: [{ body: { contains: SECRET_WA } }, { payload: { contains: SECRET_WA } }] } })));
  });
  await check("14. servidor caído: mensaje entendible y reintento sin duplicar la acción", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    const down = await tap(ANA_WA, "Mi resumen", { fault: "antes" });
    assert.equal(down.outcome.status, "fallido");
    const failNotice = await prisma.outboundMessage.findFirstOrThrow({ where: { address: ANA_WA }, orderBy: { createdAt: "desc" } });
    assert.match(failNotice.body, /Estoy verificando si quedó registrado/);
    assert.ok((await retryPendingInbound({ transport: simulatorTransport, origin: botOrigin }, 20, "SIMULADOR")) >= 1);
    // Falla DESPUÉS de crear la solicitud: el reintento no la duplica.
    await say(ANA_WA, "menu");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Nueva consulta");
    await pickTopic(ANA_WA, "Otra consulta");
    await say(ANA_WA, "Solicitud con caída");
    await tap(ANA_WA, "Sin adjunto");
    const before = await prisma.serviceRequest.count();
    const r = await tap(ANA_WA, "Enviar al estudio", { fault: "despues" });
    assert.equal(r.outcome.status, "fallido");
    assert.equal(await prisma.serviceRequest.count(), before + 1);
    await retryPendingInbound({ transport: simulatorTransport, origin: botOrigin }, 20, "SIMULADOR");
    assert.equal(await prisma.serviceRequest.count(), before + 1);
    assert.equal(await prisma.inboundEvent.count({ where: { status: "FALLIDO", provider: "SIMULADOR" } }), 0);
  });
  await check("14b. reintento automático: toma los fallidos recientes de Meta y deja los de hace más de 6 horas", async () => {
    await say(ANA_WA, "menu");
    const recent = await tap(ANA_WA, "Mi resumen", { fault: "antes" });
    assert.equal(recent.outcome.status, "fallido");
    const old = await tap(ANA_WA, "Mi resumen", { fault: "antes" });
    assert.equal(old.outcome.status, "fallido");
    const failed = await prisma.inboundEvent.findMany({ where: { status: "FALLIDO", provider: "SIMULADOR", address: ANA_WA }, orderBy: { receivedAt: "asc" } });
    assert.equal(failed.length, 2);
    // Se los hace pasar por eventos de Meta (el ciclo automático solo mira Meta); uno de hace 7 horas.
    await prisma.inboundEvent.update({ where: { id: failed[0].id }, data: { provider: "META", receivedAt: new Date(Date.now() - 7 * 3_600_000) } });
    await prisma.inboundEvent.update({ where: { id: failed[1].id }, data: { provider: "META" } });
    assert.equal(await retryTick(simulatorTransport, botOrigin), 1);
    assert.equal((await prisma.inboundEvent.findUniqueOrThrow({ where: { id: failed[1].id } })).status, "PROCESADO");
    assert.equal((await prisma.inboundEvent.findUniqueOrThrow({ where: { id: failed[0].id } })).status, "FALLIDO");
    await prisma.inboundEvent.update({ where: { id: failed[0].id }, data: { attempts: 3 } }); // que no lo tomen otras pruebas
  });
  await check("15. operación guardada aunque la respuesta no se pudo enviar: queda registrada y no se repite", async () => {
    const failing: MessagingTransport = { name: "FALLA", send: async () => ({ status: "FALLIDO", error: "simulada" }) };
    await say(ANA_WA, "menu");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Nueva consulta");
    await pickTopic(ANA_WA, "Otra consulta");
    await say(ANA_WA, "Solicitud sin respuesta enviada");
    await tap(ANA_WA, "Sin adjunto");
    const before = await prisma.serviceRequest.count();
    const r = await tap(ANA_WA, "Enviar al estudio", { transport: failing });
    assert.equal(r.outcome.status, "procesado");
    assert.equal(await prisma.serviceRequest.count(), before + 1);
    const out = await prisma.outboundMessage.findMany({ where: { address: ANA_WA }, orderBy: { createdAt: "desc" }, take: 2 });
    assert.ok(out.every((o) => o.status === "FALLIDO"));
    // El cliente la ve en Mis solicitudes aunque no le llegó la confirmación.
    await say(ANA_WA, "menu");
    await tap(ANA_WA, "Mi estudio");
    assert.match((await tap(ANA_WA, "Ver mis solicitudes")).text, /Solicitud sin respuesta/);
    const sinResp = await prisma.serviceRequest.findFirstOrThrow({ where: { subject: { contains: "Solicitud sin respuesta" } } });
    assert.ok(lastReplies.get(ANA_WA)!.some((m) => choicesOf(m).some((c) => c.description?.startsWith(requestCode(sinResp.id)))));
  });
  await check("16. datos incompletos: el bot lo dice, sin cifras inventadas ni 'sin deuda'", async () => {
    const diego = await byName("Diego Fernández");
    await prisma.taxpayerAccess.create({ data: { userId: clienteA.id, taxpayerId: diego.id, status: "APROBADO" } });
    await useTaxpayer(ANA_WA, "Diego Fernández");
    assert.match((await tap(ANA_WA, "Mi resumen")).text, /\(parcial\)|Tenemos tu facturación desde/);
    await say(ANA_WA, "menu");
    assert.match((await tap(ANA_WA, "Categoría y límites")).text, /no se puede calcular/i);
    await say(ANA_WA, "menu");
    await tap(ANA_WA, "Deudas y vencimientos");
    const debts = await tap(ANA_WA, "Próximos vencimientos");
    assert.match(debts.text, /Todavía no hay (vencimientos informados|una revisión de deudas)/);
    assert.ok(!/Sin deuda/i.test(debts.text));
    await prisma.taxpayerAccess.deleteMany({ where: { userId: clienteA.id, taxpayerId: diego.id } });
  });
  await check("17. opción de un mensaje anterior: no ejecuta nada y se ofrecen las opciones vigentes", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    const old = choice(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Mi cuenta");
    const before = await conv(ANA_WA);
    const r = await send(ANA_WA, { text: old.title, choiceId: old.id });
    assert.match(r.text, /ya no está vigente/);
    assert.ok(r.text.includes("Ver mis datos")); // repite el mensaje vigente (Mi cuenta)
    assert.equal((await conv(ANA_WA)).token, before.token);
    // Un id inventado tampoco hace nada.
    assert.match((await send(ANA_WA, { text: "x", choiceId: "abcd.1" })).text, /ya no está vigente/);
  });
  await check("18. un 'sí' escrito nunca confirma; el número de la opción funciona sin botones", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Nueva consulta");
    await pickTopic(ANA_WA, "Otra consulta");
    await say(ANA_WA, "Consulta para probar el sí escrito");
    await tap(ANA_WA, "Sin adjunto");
    const before = await prisma.serviceRequest.count();
    assert.match((await say(ANA_WA, "sí")).text, /No tomo un "sí" escrito/);
    assert.equal(await prisma.serviceRequest.count(), before);
    await tap(ANA_WA, "Cancelar");
    // Cliente sin mensajes interactivos: responde con el número.
    const menu = await say(ANA_WA, "menu");
    const n = choicesOf(menu.replies.at(-1)!).findIndex((c) => c.title === "Mi resumen") + 1;
    assert.match(fallbackText(menu.replies.at(-1)!), new RegExp(`${n}\\. Mi resumen`));
    assert.match((await say(ANA_WA, String(n))).text, /Mi resumen de Ana Gómez · /);
  });
  await check("19. límites de WhatsApp: títulos recortados y nunca más de 3 botones o 10 filas", () => {
    const b = buttonsMessage("x", [{ id: "t.1", title: "Un título demasiado largo para un botón" }]);
    assert.ok(b.kind === "buttons" && b.buttons[0].title.length <= 20);
    assert.throws(() => buttonsMessage("x", [1, 2, 3, 4].map((i) => ({ id: `t.${i}`, title: `B${i}` }))));
    assert.throws(() => listMessage("x", "Ver", [{ rows: Array.from({ length: 11 }, (_, i) => ({ id: `t.${i}`, title: `F${i}` })) }]));
    for (const m of lastReplies.values()) for (const msg of m) for (const c of choicesOf(msg)) assert.ok(c.title.length <= 24 && c.id.length <= 200);
  });
  await check("20. cambio de contribuyente con una factura a medio cargar: se resuelve explícitamente", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Facturación");
    await tap(ANA_WA, "Preparar factura");
    const ask = await tap(ANA_WA, "Otro contribuyente");
    assert.match(ask.text, /a medio cargar para Ana Gómez/);
    assert.match((await tap(ANA_WA, "Seguir con")).text, /factura C para Ana Gómez/);
    await tap(ANA_WA, "Otro contribuyente");
    await tap(ANA_WA, "Cancelar y cambiar");
    assert.match((await tap(ANA_WA, "Martín Gómez")).text, /Ahora estás consultando Martín Gómez/);
    assert.equal((await conv(ANA_WA)).flow, null);
  });
  await check("21. factura guiada: datos inválidos se corrigen, el total lo calcula el servidor y se emite una sola vez (simulación)", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Facturación");
    await tap(ANA_WA, "Preparar factura");
    await tap(ANA_WA, "Sí, continuar");
    await tap(ANA_WA, "Nuevo receptor");
    // Consumidor final sin CUIT: DNI → nombre → cómo guardarlo → confirmación.
    await tap(ANA_WA, "Sin CUIT");
    await tap(ANA_WA, "DNI");
    assert.match((await say(ANA_WA, "123")).text, /7 u 8 números/);
    await say(ANA_WA, "30111222");
    await say(ANA_WA, "Cliente WhatsApp SRL");
    assert.match((await tap(ANA_WA, "Solo esta vez")).text, /No se guarda/);
    const concept = await tap(ANA_WA, "Confirmar y seguir");
    if (/ya usaste/.test(concept.text)) await tap(ANA_WA, "Escribir otro concepto");
    await say(ANA_WA, "Diseño de logo por WhatsApp");
    await tap(ANA_WA, "Otra cantidad");
    await say(ANA_WA, "1,5");
    assert.match((await say(ANA_WA, "abc")).text, /No pude interpretar el importe/);
    await say(ANA_WA, "10000");
    await tap(ANA_WA, "Continuar");
    const summary = await tap(ANA_WA, /^Hoy/);
    assert.match(summary.text, /Borrador guardado/);
    assert.ok(summary.text.includes(formatARS(1_500_000n)), summary.text); // 1,5 × $ 10.000
    const before = await prisma.invoice.count({ where: { taxpayerId: ana.id, status: "SIMULADO" } });
    const confirm = choice(ANA_WA, "Confirmar simulación");
    const emitted = await send(ANA_WA, { text: confirm.title, choiceId: confirm.id });
    assert.match(emitted.text, /Factura simulada .* emitida a Cliente WhatsApp SRL/);
    assert.match(emitted.text, /sin CAE y sin validez fiscal/);
    assert.equal(await prisma.invoice.count({ where: { taxpayerId: ana.id, status: "SIMULADO" } }), before + 1);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { taxpayerId: ana.id, recipientName: "Cliente WhatsApp SRL" } });
    assert.equal(inv.amountCents, 1_500_000n);
    assert.ok(await getAuthorizedInvoice(clienteA, inv.id)); // la misma factura en la web
    // Un segundo toque del botón de confirmar ya no emite otra.
    const s2 = await send(ANA_WA, { text: confirm.title, choiceId: confirm.id });
    assert.match(s2.text, /ya no está vigente/);
    assert.equal(await prisma.invoice.count({ where: { taxpayerId: ana.id, status: "SIMULADO" } }), before + 1);
    // Ver comprobantes → el emitido aparece con su detalle.
    await tap(ANA_WA, "Ver comprobantes");
    await tap(ANA_WA, "Este mes");
    await tap(ANA_WA, "Emitidas (simulación)");
    assert.match((await tap(ANA_WA, formatInvoiceNumber(inv.invoiceType, inv.pointOfSale, inv.number!))).text, /Cliente WhatsApp SRL/);
    assert.ok(!(await prisma.invoice.findFirst({ where: { recipientName: "Cliente WhatsApp SRL", status: "BORRADOR" } })));
  });
  await check("22. informar un pago: comprobante obligatorio, archivo inválido rechazado, resumen y una sola operación", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Deudas y vencimientos");
    await tap(ANA_WA, "Informar un pago");
    const target = (await getDebtSummary(ana.id)).upcoming[0];
    await tap(ANA_WA, target.concept.slice(0, 20));
    await tap(ANA_WA, "Hoy");
    await tap(ANA_WA, "Sí, ese importe");
    assert.match((await say(ANA_WA, "ya lo pagué")).text, /Estoy esperando un archivo/);
    const bad = await sendFile(ANA_WA, { name: "nota.txt", type: "text/plain", bytes: new TextEncoder().encode("hola") });
    assert.match(bad.text, /No pude recibir el archivo/);
    assert.match(bad.text, /comprobante de pago/); // repite el pedido vigente
    const summary = await sendFile(ANA_WA, pdfFile("pago-whatsapp.pdf"));
    assert.match(summary.text, /Revisá el pago que vas a informar[\s\S]*pago-whatsapp\.pdf/);
    assert.ok(summary.text.includes(formatARS(target.amountCents!)));
    const ok = await tap(ANA_WA, "Informar pago");
    assert.match(ok.text, /informamos el pago/);
    const ob = await prisma.obligation.findUniqueOrThrow({ where: { id: target.id } });
    assert.equal(ob.status, "PAGO_INFORMADO");
    assert.equal((await prisma.document.findFirstOrThrow({ where: { obligationId: target.id } })).category, "COMPROBANTE_PAGO");
    const req = await prisma.serviceRequest.findFirstOrThrow({ where: { obligationId: target.id } });
    assert.equal(req.channel, "WHATSAPP");
  });
  await check("23. recorrido sin terminar: después de horas se ofrece retomarlo o descartarlo", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Documentos");
    // "Otro documento" pide una breve descripción antes de crear la solicitud.
    assert.match((await tap(ANA_WA, "Otro documento")).text, /¿Qué documento necesitás para Ana Gómez\?/);
    await prisma.botConversation.update({
      where: { channel_address: { channel: "WHATSAPP", address: ANA_WA } },
      data: { updatedAt: new Date(Date.now() - 3 * 60 * 60 * 1000) },
    });
    assert.match((await say(ANA_WA, "quiero seguir")).text, /Tenías un pedido de documento sin terminar/);
    assert.match((await tap(ANA_WA, "Retomar")).text, /¿Qué documento necesitás/);
    assert.match((await say(ANA_WA, "Formulario 184 de 2025")).text, /Listo: pedimos Formulario 184 de 2025 para Ana Gómez\.\nNúmero de solicitud: S-/);
    const req = await prisma.serviceRequest.findFirstOrThrow({ where: { subject: "Pido: Formulario 184 de 2025", channel: "WHATSAPP" } });
    assert.equal(req.topic, "DOCUMENTACION");
    assert.match((await prisma.requestMessage.findFirstOrThrow({ where: { requestId: req.id } })).body, /Necesito: Formulario 184 de 2025/);
  });
  await check("24. hablar con el estudio: los mensajes libres van a la solicitud hasta volver al asistente", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Nueva consulta");
    await pickTopic(ANA_WA, "Categoría");
    await say(ANA_WA, "Quiero hablar con alguien por mi categoría");
    await tap(ANA_WA, "Sin adjunto");
    assert.match((await tap(ANA_WA, "Enviar al estudio")).text, /Lo que escribas ahora se suma a la solicitud/);
    const req = await prisma.serviceRequest.findFirstOrThrow({ where: { subject: { contains: "Quiero hablar con alguien" } }, include: { messages: true } });
    assert.match((await say(ANA_WA, "Además tengo una duda con la cuota")).text, /Agregué tu mensaje a la solicitud/);
    assert.ok((await prisma.requestMessage.findMany({ where: { requestId: req.id } })).some((m) => m.body.includes("Además tengo una duda")));
    assert.match((await tap(ANA_WA, "Volver al asistente")).text, /¿Qué necesitás\?/);
  });
  await check("26. archivo rechazado: el motivo se guarda y se explica también si el mensaje se reintenta", async () => {
    await say(NUEVO, "menu");
    const id = "verify-archivo-rechazado";
    const first = await send(NUEVO, { uploadError: "el tipo de archivo no está permitido." }, { id, fault: "antes" });
    assert.equal(first.outcome.status, "fallido");
    const event = await prisma.inboundEvent.findFirstOrThrow({ where: { providerId: id } });
    assert.equal(event.uploadError, "el tipo de archivo no está permitido.");
    await retryPendingInbound({ transport: simulatorTransport, origin: botOrigin }, 20, "SIMULADOR");
    const reply = await prisma.outboundMessage.findFirstOrThrow({ where: { inboundId: event.id, body: { contains: "No pude recibir el archivo" } } });
    assert.match(reply.body, /el tipo de archivo no está permitido/);
  });
  await check("27. los archivos del bot se borran a las 24 horas; un borrador sin su adjunto lo pide de nuevo", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Mi estudio");
    await tap(ANA_WA, "Nueva consulta");
    await pickTopic(ANA_WA, "Otra consulta");
    await say(ANA_WA, "Consulta con adjunto viejo");
    await tap(ANA_WA, "Adjuntar archivo");
    await sendFile(ANA_WA, pdfFile("viejo.pdf"));
    const upload = await prisma.botUpload.findFirstOrThrow({ where: { fileName: "viejo.pdf" } });
    assert.ok(await storage.get(upload.storageKey));
    // Recién subido no se borra; con más de 24 horas, sí (archivo y registro).
    assert.equal(await cleanupOldUploads(new Date()), 0);
    assert.ok((await cleanupOldUploads(new Date(Date.now() + (UPLOAD_KEEP_HOURS + 1) * 60 * 60 * 1000))) >= 1);
    assert.equal(await prisma.botUpload.findUnique({ where: { id: upload.id } }), null);
    assert.equal(await storage.get(upload.storageKey), null);
    const before = await prisma.serviceRequest.count();
    const r = await tap(ANA_WA, "Enviar al estudio");
    assert.match(r.text, /No encuentro el archivo que habías adjuntado/);
    assert.equal(await prisma.serviceRequest.count(), before);
    await tap(ANA_WA, "Sin adjunto");
    assert.match((await tap(ANA_WA, "Enviar al estudio")).text, /quedó enviada al estudio/);
    assert.equal(await prisma.serviceRequest.count(), before + 1);
  });
  await check("28. alta completa por el chat: valida los datos, crea la cuenta con contraseña temporal, vincula el número y pide el acceso", async () => {
    const LUCIA = "+5491155550105";
    const email = "lucia.alta@ejemplo.com";
    const users = await prisma.user.count();
    assert.match((await say(LUCIA, "hola, quiero darme de alta")).text, /Te creo la cuenta acá mismo/);
    await tap(LUCIA, "Empezar");
    assert.match((await say(LUCIA, "Lucía")).text, /nombre y apellido/);
    assert.match((await say(LUCIA, "Lucía Fernández")).text, /correo electrónico/);
    assert.match((await say(LUCIA, "lucia@")).text, /no parece válido/);
    assert.match((await say(LUCIA, email)).text, /CUIT/);
    assert.match((await say(LUCIA, "20-12345678-0")).text, /no es válido: el último número .* tendría que ser 6/);
    assert.match((await say(LUCIA, "12-12345678-0")).text, /tiene que empezar con 20, 23, 24, 27, 30, 33, 34/);
    assert.match((await say(LUCIA, "27-28456123-1")).text, /A qué te dedicás/);
    // Después de la actividad se pide la fecha de inicio completa (sin ARCA configurado no hay mes informado); se
    // puede dejar para después.
    assert.match((await say(LUCIA, "Clases de inglés")).text, /fecha de inicio de actividad\? Está en tu constancia[\s\S]*\[La cargo después\]/);
    const summary = await tap(LUCIA, "La cargo después");
    assert.match(summary.text, /Revisá tus datos[\s\S]*27-28456123-1[\s\S]*Clases de inglés[\s\S]*Inicio de actividad: la cargás después/);
    assert.equal(await prisma.padronCheck.count({ where: { cuit: "27284561231" } }), 0); // sin ARCA no se registra una consulta
    // Un "sí" escrito no crea nada.
    assert.match((await say(LUCIA, "sí")).text, /No tomo un "sí" escrito/);
    assert.equal(await prisma.user.count(), users);
    // Corregir un dato vuelve al resumen con el resto igual.
    await tap(LUCIA, "Corregir");
    await tap(LUCIA, "Actividad");
    assert.match((await say(LUCIA, "Clases particulares de inglés")).text, /Lucía Fernández[\s\S]*Actividad: Clases particulares de inglés/);
    const done = await tap(LUCIA, "Crear mi cuenta");
    assert.match(done.text, /Creamos tu cuenta y vinculamos este WhatsApp/);
    assert.ok(!/clave fiscal:/i.test(done.text));
    // Ya no se da una contraseña por chat: se manda el correo con el botón "Activar mi cuenta".
    assert.ok(!/Contraseña|contraseña temporal/.test(done.text), done.text);
    assert.match(done.text, /Te mandamos un correo a lucia\.alta@ejemplo\.com con el botón \*Activar mi cuenta\*[\s\S]*Elegí tu contraseña[\s\S]*\[Reenviar correo\] \[Corregir correo\]/);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(await prisma.user.count(), users + 1);
    assert.equal(user.role, "CLIENTE");
    assert.ok(user.mustChangePassword);
    assert.equal(user.tempPasswordExpiresAt, null);
    assert.equal(user.phone, "+54 9 11 5555 0105");
    assert.equal((await getActiveLink(LUCIA))!.userId, user.id);
    assert.equal((await getActiveLink(LUCIA))!.method, "ALTA_BOT");
    // CUIT nuevo en el estudio: acceso inmediato, sin esperar al administrador; el estudio recibe el aviso.
    assert.match(done.text, /Ya tenés acceso a tu panel con el CUIT 27-28456123-1/);
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: user.id } });
    assert.equal(req.status, "APROBADO");
    assert.equal(req.cuit, "27284561231");
    assert.equal(req.declaredActivity, "Clases particulares de inglés");
    assert.equal(req.declaredStartDate, null); // no se inventa una fecha
    const tp = await prisma.taxpayer.findFirstOrThrow({ where: { cuit: "27284561231", studyId: admin.studyId } });
    assert.equal(tp.startDate, null);
    assert.ok(await getAuthorizedTaxpayer(await asCurrentUser(email), tp.id));
    assert.ok(await prisma.outboxEmail.findFirst({ where: { to: admin.email, subject: { contains: "Cliente nuevo: Lucía Fernández" } } }));
    /** Token del último correo de activación mandado a esa dirección (el enlace apunta al dominio configurado). */
    const activationToken = async (to: string) => {
      const m = await prisma.outboxEmail.findFirstOrThrow({ where: { to, subject: "Activá tu cuenta de ContadorIA" }, orderBy: { createdAt: "desc" } });
      assert.ok(m.body.includes(`${botOrigin}/activar?token=`), m.body);
      return m.body.match(/\/activar\?token=(\S+)/)![1];
    };
    const t1 = await activationToken(email);
    // Abrir el enlace (o la vista previa del correo) no lo consume: solo se valida.
    assert.ok(await isTokenUsable(t1, TOKEN_TYPE.ACTIVAR_CUENTA));
    assert.ok(await isTokenUsable(t1, TOKEN_TYPE.ACTIVAR_CUENTA));
    assert.match((await say(LUCIA, "menu")).text, /Estás consultando Lucía Fernández/);
    // Entrar a la web → Reenviar correo: el enlace anterior deja de servir.
    await tap(LUCIA, "Mi cuenta");
    assert.match((await tap(LUCIA, "Entrar a la web")).text, /Activar mi cuenta[\s\S]*\[Reenviar correo\]/);
    assert.match((await tap(LUCIA, "Reenviar correo")).text, /te lo reenvié\. El enlace anterior ya no sirve/);
    const t2 = await activationToken(email);
    assert.notEqual(t2, t1);
    assert.equal(await isTokenUsable(t1, TOKEN_TYPE.ACTIVAR_CUENTA), false);
    // Corregir el correo: uno ya usado por otra cuenta no se acepta (sin revelar de quién es); uno nuevo sí.
    await tap(LUCIA, "Corregir correo");
    assert.match((await say(LUCIA, "cliente.a@contadorsmart.local")).text, /No podemos usar ese correo/);
    assert.match((await say(LUCIA, "lucia.cambio@ejemplo.com")).text, /actualicé tu correo[\s\S]*lucia\.cambio@ejemplo\.com/);
    assert.equal(await isTokenUsable(t2, TOKEN_TYPE.ACTIVAR_CUENTA), false);
    const t3 = await activationToken("lucia.cambio@ejemplo.com");
    // Límite: 3 correos cada 10 minutos.
    assert.match((await tap(LUCIA, "Reenviar correo")).text, /Ya te mandamos varios correos hace poco/);
    // Activar: elige su contraseña, el correo queda confirmado y el enlace no sirve dos veces.
    assert.equal(await activateAccount(t3, "MiClave2026"), user.id);
    assert.equal(await activateAccount(t3, "OtraClave2026"), null);
    const activated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(activated.mustChangePassword, false);
    assert.ok(activated.emailVerifiedAt);
    assert.ok(await verifyPassword("MiClave2026", activated.passwordHash));
    await prisma.user.update({ where: { id: user.id }, data: { email } }); // vuelve al correo que usan las pruebas siguientes
    // Ya con su contraseña, el asistente no da ni pide contraseñas.
    await say(LUCIA, "menu");
    await tap(LUCIA, "Mi cuenta");
    assert.match((await tap(LUCIA, "Entrar a la web")).text, /Por seguridad no doy contraseñas por acá/);
  });
  await check("30. alta por chat con un CUIT que ya es de otro cliente: queda pendiente y el estudio la aprueba con aviso", async () => {
    const TERCERO = "+5491155550107";
    await say(TERCERO, "quiero darme de alta");
    await tap(TERCERO, "Empezar");
    await say(TERCERO, "Elena Copia");
    await say(TERCERO, "elena.copia@ejemplo.com");
    await say(TERCERO, elena.cuit);
    await say(TERCERO, "Traducciones");
    await say(TERCERO, "15/02/2022");
    const done = await tap(TERCERO, "Crear mi cuenta");
    assert.match(done.text, /ya está registrado en el estudio: por seguridad, el acceso lo confirma el estudio/);
    assert.ok(!done.text.includes("Elena Paz"));
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "elena.copia@ejemplo.com" } });
    assert.equal(await getAuthorizedTaxpayer(await asCurrentUser(user.email), elena.id), null);
    assert.match((await say(TERCERO, "menu")).text, /pendiente de revisión/);
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: user.id, status: "PENDIENTE" } });
    assert.ok((await approveRequest(admin, req.id, "", "")).ok);
    const notice = await prisma.outboundMessage.findFirstOrThrow({ where: { address: TERCERO, kind: "AVISO" }, orderBy: { createdAt: "desc" } });
    assert.match(notice.body, /aprobó tu acceso a Elena Paz/);
    assert.match((await say(TERCERO, "menu")).text, /Estás consultando Elena Paz/);
  });
  await check("29. alta por chat con un correo que ya tiene cuenta: no la crea ni la revela; se puede usar otro correo", async () => {
    const OTRO = "+5491155550106";
    const users = await prisma.user.count();
    await say(OTRO, "hola");
    await tap(OTRO, "Quiero registrarme");
    await tap(OTRO, "Empezar");
    await say(OTRO, "Ana Copia");
    await say(OTRO, "cliente.a@contadorsmart.local");
    await say(OTRO, "27-33445599-3");
    await say(OTRO, "Diseño");
    await say(OTRO, "10/01/2024");
    const r = await tap(OTRO, "Crear mi cuenta");
    assert.match(r.text, /No pudimos crear la cuenta con ese correo/);
    assert.ok(!r.text.includes("Ana Gómez"));
    assert.equal(await prisma.user.count(), users);
    assert.equal(await getActiveLink(OTRO), null);
    await tap(OTRO, "Usar otro correo");
    await say(OTRO, "ana.copia@ejemplo.com");
    assert.match((await tap(OTRO, "Crear mi cuenta")).text, /Creamos tu cuenta/);
    assert.equal(await prisma.user.count(), users + 1);
  });
  await check("25. recursos ajenos: aunque se fuerce una opción con el id de otra persona, no se muestran", async () => {
    const ajena = await createRequest(clienteB, { taxpayerId: bruno.id, topic: "OTRO", subject: "Solicitud privada de Bruno", body: "Privado" }, [], botOrigin);
    assert.ok(ajena.ok);
    await useTaxpayer(ANA_WA, "Ana Gómez");
    const row = await prisma.botConversation.findUniqueOrThrow({ where: { channel_address: { channel: "WHATSAPP", address: ANA_WA } } });
    const state = JSON.parse(row.state);
    state.options["1"] = { a: "s.ver", v: ajena.requestId };
    await prisma.botConversation.update({ where: { id: row.id }, data: { state: JSON.stringify(state) } });
    const r = await send(ANA_WA, { text: "x", choiceId: `${state.token}.1` });
    assert.match(r.text, /no está disponible/);
    assert.ok(!r.text.includes("Solicitud privada de Bruno"));
  });

  console.log("Mejoras del primer testing con usuarios");
  const LUCIA_EMAIL = "lucia.alta@ejemplo.com";
  const LUCIA_WA = "+5491155550105";
  const lucia = await asCurrentUser(LUCIA_EMAIL);
  const luciaTp = await prisma.taxpayer.findFirstOrThrow({ where: { cuit: "27284561231", studyId: admin.studyId } });
  /** CUIT con dígito verificador válido a partir de los primeros 10 números. */
  const validCuit = (first10: string) => {
    for (let n = Number(first10); ; n++) {
      const body = String(n).padStart(10, "0");
      const d = cuitCheckDigit(body);
      if (d !== null) return body + d;
    }
  };

  await check("M1. alta por chat iniciada con el recorrido anterior (esperando la fecha): se completa sin trabarse y conserva el dato", async () => {
    const OLD = "+5491155550190";
    await say(OLD, "hola, quiero darme de alta");
    await tap(OLD, "Empezar");
    await say(OLD, "Marta Vieja");
    await say(OLD, "marta.vieja@ejemplo.com");
    await say(OLD, validCuit("2733445566"));
    await say(OLD, "Peluquería");
    // Se simula una conversación guardada antes del cambio: esperando "desde cuándo facturás".
    const row = await prisma.botConversation.findUniqueOrThrow({ where: { channel_address: { channel: "WHATSAPP", address: OLD } } });
    const state = JSON.parse(row.state);
    state.step = "g.desde";
    state.data.lastPrompt = "g.desde";
    await prisma.botConversation.update({ where: { id: row.id }, data: { state: JSON.stringify(state) } });
    // Ya no se supone el día 1: con mes y año se pide la fecha completa.
    assert.match((await say(OLD, "03/2022")).text, /fecha de inicio de actividad/);
    const summary = await say(OLD, "15/03/2022");
    assert.match(summary.text, /Revisá tus datos[\s\S]*Inicio de actividad: 15\/03\/2022/);
    await tap(OLD, "Crear mi cuenta");
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "marta.vieja@ejemplo.com" } });
    const req = await prisma.accessRequest.findFirstOrThrow({ where: { userId: user.id } });
    assert.equal(req.declaredStartDate, "2022-03-15");
    // Otra conversación vieja en el mismo paso, con una respuesta que no es fecha: sigue igual al resumen.
    const OLD2 = "+5491155550191";
    await say(OLD2, "hola, quiero darme de alta");
    await tap(OLD2, "Empezar");
    await say(OLD2, "Nora Vieja");
    await say(OLD2, "nora.vieja@ejemplo.com");
    await say(OLD2, validCuit("2744556677"));
    await say(OLD2, "Costura");
    const row2 = await prisma.botConversation.findUniqueOrThrow({ where: { channel_address: { channel: "WHATSAPP", address: OLD2 } } });
    const state2 = JSON.parse(row2.state);
    state2.step = "g.desde";
    await prisma.botConversation.update({ where: { id: row2.id }, data: { state: JSON.stringify(state2) } });
    assert.match((await say(OLD2, "no me acuerdo")).text, /fecha de inicio de actividad/);
    const s2 = await tap(OLD2, "La cargo después");
    assert.match(s2.text, /Revisá tus datos[\s\S]*la cargás después/);
  });

  await check("M2. asociación web sin fecha de inicio: se acepta; una fecha futura se rechaza", async () => {
    const someone = await asCurrentUser("cliente.b@contadorsmart.local");
    const cuit = validCuit("2055667788");
    const bad = await requestAssociation(someone, { cuit, name: "Sin Fecha", activity: "Pruebas", category: "", startDate: "2999-01-01" });
    assert.equal(bad.ok, false);
    const ok = await requestAssociation(someone, { cuit, name: "Sin Fecha", activity: "Pruebas", category: "" });
    assert.ok(ok.ok, JSON.stringify(ok));
    const tp = await prisma.taxpayer.findFirstOrThrow({ where: { cuit, studyId: someone.studyId } });
    assert.equal(tp.startDate, null);
  });

  await check("M3. fecha de inicio faltante: cobertura, cálculo del límite y categoría orientativa lo explican (sin inventar una fecha)", () => {
    const rolling: PeriodMetric = { key: "movil12", label: "", description: "", from: "2025-11-01", to: "2026-10-31", totalCents: 100n, invoiceCount: 1, coverage: "COMPLETA" };
    const scale: ScaleInfo = { id: "s", name: "Escala", status: "VIGENTE", source: "x", validFrom: "2025-01-01", validTo: null, limits: [{ code: "A", annualLimitCents: 1000n }, { code: "K", annualLimitCents: 5000n }] };
    const m = computeMargin("A", null, rolling, scale);
    assert.ok(m.available && /Falta la fecha de inicio/.test(m.note ?? ""));
    const s = suggestCategory(null, rolling, scale);
    assert.ok(!s.available && /Falta la fecha de inicio/.test(s.reason));
    // Sin fecha no se supone nada: el período entero tiene que estar cubierto.
    assert.equal(coverageFor({ fromDate: "2026-01-01", complete: true, source: "x", updatedAt: new Date() }, null, "2025-11-01", "2026-10-31"), "PARCIAL");
  });

  await check("M4. fecha de inicio: el cliente la carga si falta; corregirla es del estudio; validaciones", async () => {
    assert.equal(parseStartDate("15/03/2022"), "2022-03-15");
    assert.equal(parseStartDate("31/02/2022"), null);
    const future = await setStartDate(lucia, luciaTp.id, "01/01/2999");
    assert.equal(future.ok, false);
    assert.equal((await setStartDate(clienteA, luciaTp.id, "01/03/2023")).ok, false); // contribuyente ajeno
    assert.ok((await setStartDate(lucia, luciaTp.id, "01/03/2023")).ok);
    assert.equal((await prisma.taxpayer.findUniqueOrThrow({ where: { id: luciaTp.id } })).startDate, "2023-03-01");
    const again = await setStartDate(lucia, luciaTp.id, "01/04/2023");
    assert.ok(!again.ok && /la corrija/.test(again.message));
    assert.ok((await setStartDate(admin, luciaTp.id, "15/03/2023")).ok); // el estudio corrige
    assert.ok(await prisma.auditEvent.findFirst({ where: { action: "TAXPAYER_START_DATE", entityId: luciaTp.id, actorId: admin.id } }));
    // Vuelve a quedar sin fecha para la prueba siguiente.
    await prisma.taxpayer.update({ where: { id: luciaTp.id }, data: { startDate: null } });
  });

  await check("M5. emitir sin fecha de inicio: se pide en ese momento (web y bot) y después se emite con confirmación", async () => {
    const draft = await saveDraft(lucia, luciaTp.id, {
      issueDate: todayAR(),
      recipientMode: "nuevo",
      recipientId: "",
      recipientName: "Consumidor Final",
      docType: "SIN_IDENTIFICAR",
      docNumber: "",
      taxCondition: "CONSUMIDOR_FINAL",
      saveRecipient: false,
      items: [{ description: "Clase", quantity: "1", unitPrice: "1000" }],
    });
    assert.ok(draft.ok && draft.invoiceId, JSON.stringify(draft));
    const blocked = await emitInvoice(lucia, draft.invoiceId!, "m5-web-emision-sin-fecha", false);
    assert.ok(!blocked.ok && blocked.message === START_DATE_MISSING_TO_EMIT, JSON.stringify(blocked));
    // Cuenta existente con un borrador: lo retoma por el bot, al confirmar se pide la fecha una vez, se guarda y la
    // emisión se confirma de nuevo.
    await say(LUCIA_WA, "menu");
    await tap(LUCIA_WA, "Facturación");
    await tap(LUCIA_WA, "Continuar borrador");
    await tap(LUCIA_WA, "Consumidor Final");
    await tap(LUCIA_WA, "Continuar");
    const ask = await tap(LUCIA_WA, "Confirmar simulación");
    assert.match(ask.text, /falta la fecha de inicio de actividad/i);
    assert.match((await say(LUCIA_WA, "32/13/2020")).text, /fecha completa/);
    const back = await say(LUCIA_WA, "01/03/2023");
    assert.match(back.text, /Listo: inicio de actividad 01\/03\/2023[\s\S]*Borrador guardado/);
    const emitted = await tap(LUCIA_WA, "Confirmar simulación");
    assert.match(emitted.text, /Factura simulada .* emitida/);
    assert.equal((await prisma.taxpayer.findUniqueOrThrow({ where: { id: luciaTp.id } })).startDate, "2023-03-01");
    // Factura nueva sin fecha: se verifica al inicio (datos del emisor) y se pide antes de cargar nada.
    await prisma.taxpayer.update({ where: { id: luciaTp.id }, data: { startDate: null } });
    await say(LUCIA_WA, "menu");
    await tap(LUCIA_WA, "Facturación");
    const start = await tap(LUCIA_WA, "Preparar factura");
    assert.match(start.text, /Emisor: Lucía Fernández · CUIT 27-28456123-1 · Inicio de actividad: falta[\s\S]*Antes de seguir falta la fecha de inicio/);
    assert.match((await say(LUCIA_WA, "01/03/2023")).text, /Listo: inicio de actividad 01\/03\/2023[\s\S]*\[Nuevo receptor\]/);
    await say(LUCIA_WA, "menu");
  });

  await check("M6. receptor nuevo por el bot: CUIT primero, padrón no conectado → razón social a mano, alias aparte, sin duplicados", async () => {
    const cuit = validCuit("3071234567");
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Facturación");
    await tap(ANA_WA, "Preparar factura");
    await tap(ANA_WA, "Sí, continuar");
    const first = await tap(ANA_WA, "Nuevo receptor");
    assert.match(first.text, /CUIT del receptor/);
    assert.match((await say(ANA_WA, "20-12345678-0")).text, /no es válido/);
    const manual = await say(ANA_WA, cuit);
    assert.match(manual.text, /No pude consultar la razón social: la consulta al padrón de ARCA no está configurada en este servidor/);
    assert.match(manual.text, /no confirma que esté inscripto/);
    const cond = await say(ANA_WA, "Inmobiliaria Real SA");
    assert.match(cond.text, /condición frente al IVA de Inmobiliaria Real SA/);
    const how = await tap(ANA_WA, "Responsable inscripto");
    assert.match(how.text, /¿Cómo guardamos a Inmobiliaria Real SA/);
    await tap(ANA_WA, "Con otro nombre");
    assert.match((await say(ANA_WA, "x")).text, /entre 2 y 60/);
    const confirm = await say(ANA_WA, "Alquiler local");
    assert.match(confirm.text, /Razón social: Inmobiliaria Real SA\n[\s\S]*Se guarda como: Alquiler local/);
    assert.ok(!/dato de/.test(confirm.text)); // no se presenta como dato de ARCA
    await tap(ANA_WA, "Confirmar y seguir");
    const c = await say(ANA_WA, "Alquiler noviembre");
    if (/ya usaste/.test(c.text)) {
      await tap(ANA_WA, "Escribir otro concepto");
      await say(ANA_WA, "Alquiler noviembre");
    }
    await tap(ANA_WA, "1");
    await say(ANA_WA, "250000");
    await tap(ANA_WA, "Continuar");
    const summary = await tap(ANA_WA, /^Hoy/);
    assert.match(summary.text, /Receptor: Inmobiliaria Real SA/); // en la factura va la razón social, no el alias
    const saved = await prisma.invoiceRecipient.findMany({ where: { taxpayerId: ana.id, docNumber: cuit } });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, "Inmobiliaria Real SA");
    assert.equal(saved[0].alias, "Alquiler local");
    await tap(ANA_WA, "Guardar borrador");
    // Mismo CUIT otra vez: ofrece reutilizarlo en lugar de duplicarlo.
    await tap(ANA_WA, "Menú");
    await tap(ANA_WA, "Facturación");
    await tap(ANA_WA, "Preparar factura");
    await tap(ANA_WA, "Sí, continuar");
    await tap(ANA_WA, "Nuevo receptor");
    const dup = await say(ANA_WA, cuit);
    assert.match(dup.text, /Ya tenés guardado a Alquiler local \(Inmobiliaria Real SA\)/);
    await tap(ANA_WA, "Usar ese receptor");
    assert.equal(await prisma.invoiceRecipient.count({ where: { taxpayerId: ana.id, docNumber: cuit } }), 1);
    // En la web, guardar otra vez el mismo CUIT reutiliza el receptor guardado.
    const web = await saveDraft(clienteA, ana.id, {
      issueDate: todayAR(),
      recipientMode: "nuevo",
      recipientId: "",
      recipientName: "Inmobiliaria Real SA",
      docType: "CUIT",
      docNumber: cuit,
      taxCondition: "RESPONSABLE_INSCRIPTO",
      saveRecipient: true,
      recipientAlias: "Otro alias",
      items: [{ description: "Alquiler", quantity: "1", unitPrice: "1000" }],
    });
    assert.ok(web.ok);
    assert.equal(await prisma.invoiceRecipient.count({ where: { taxpayerId: ana.id, docNumber: cuit } }), 1);
    const bad = await saveDraft(clienteA, ana.id, {
      issueDate: todayAR(),
      recipientMode: "nuevo",
      recipientId: "",
      recipientName: "Alguien",
      docType: "DNI",
      docNumber: "30111222",
      taxCondition: "CONSUMIDOR_FINAL",
      saveRecipient: true,
      recipientAlias: "x",
      items: [{ description: "Algo", quantity: "1", unitPrice: "1000" }],
    });
    assert.ok(!bad.ok && bad.fieldErrors?.recipientAlias);
    // Aislamiento: otro cliente no ve ni puede usar ese receptor.
    assert.ok(!(await listRecipients(bruno.id)).some((r) => r.docNumber === cuit));
    assert.equal(await findSavedRecipient(bruno.id, "CUIT", cuit), null);
    const foreign = await saveDraft(clienteB, bruno.id, {
      issueDate: todayAR(),
      recipientMode: "existente",
      recipientId: saved[0].id,
      recipientName: "",
      docType: "",
      docNumber: "",
      taxCondition: "",
      saveRecipient: false,
      items: [{ description: "Algo", quantity: "1", unitPrice: "1000" }],
    });
    assert.ok(!foreign.ok && foreign.fieldErrors?.recipientId);
    await say(ANA_WA, "menu");
  });

  await check("M7. consulta al padrón con dobles de prueba: datos encontrados se muestran con su fuente; si falla, recorrido manual", async () => {
    const cuit = validCuit("3070000001");
    setPadronForTests({ lookup: async () => ({ status: "ENCONTRADO", legalName: "Prueba Padrón SRL", taxCondition: "MONOTRIBUTO", source: "Doble de prueba" }) });
    try {
      await useTaxpayer(ANA_WA, "Ana Gómez");
      await tap(ANA_WA, "Facturación");
      await tap(ANA_WA, "Preparar factura");
      await tap(ANA_WA, "Sí, continuar");
      await tap(ANA_WA, "Nuevo receptor");
      const found = await say(ANA_WA, cuit);
      assert.match(found.text, /Datos de Doble de prueba[\s\S]*Razón social: Prueba Padrón SRL[\s\S]*¿Cómo guardamos/);
      const confirm = await tap(ANA_WA, "Con la razón social");
      assert.match(confirm.text, /Prueba Padrón SRL \(dato de Doble de prueba\)[\s\S]*Monotributista/);
      setPadronForTests({ lookup: async () => { throw new Error("timeout"); } });
      await tap(ANA_WA, "Corregir");
      const failed = await say(ANA_WA, validCuit("3070000099"));
      assert.match(failed.text, /el servicio de ARCA no respondió[\s\S]*Escribí la razón social/);
    } finally {
      setPadronForTests(null);
      await say(ANA_WA, "menu");
    }
  });

  await check("M8. Mi resumen: sin 'Consultar al estudio' (sigue en el menú principal) y con el texto del límite", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    const r = await tap(ANA_WA, "Mi resumen");
    assert.ok(!hasChoice(ANA_WA, "Consultar al estudio"), r.text);
    assert.ok(hasChoice(ANA_WA, "Cambiar período") && hasChoice(ANA_WA, "Menú"));
    // El mes de Mi resumen es para ver movimientos: la categoría tiene su propio período.
    assert.match(r.text, /Tu categoría se evalúa con otro período \(12 meses\)/);
    assert.ok(!/[Mm]argen/.test(r.text), r.text);
    await say(ANA_WA, "menu");
    assert.ok(hasChoice(ANA_WA, "Mi estudio"));
    const talk = await tap(ANA_WA, "Mi estudio");
    assert.ok(talk.replies.length > 0);
    await say(ANA_WA, "menu");
  });

  await check("E3. Mi resumen: mes con facturación, cero confirmado y sin información; cambiar de período actualiza fechas y valores", async () => {
    const ana = await byName("Ana Gómez");
    const carla = await byName("Carla Ruiz");
    const anaMonth = (await getDashboardData(ana, todayAR())).periods.find((p) => p.key === "mensual")!;
    const carlaMonth = (await getDashboardData(carla, todayAR())).periods.find((p) => p.key === "mensual")!;
    assert.equal(billingSituation(carlaMonth), "CONFIRMADO");
    assert.equal(billingHeadline(carlaMonth), `Facturación del período: ${formatARS(0n)}`);
    assert.match(billingDetail(carlaMonth, null), /No hubo facturas en este período/);
    // Parcial con comprobantes: importe marcado como parcial; parcial sin comprobantes: sin información.
    const partial = { ...anaMonth, coverage: "PARCIAL" as const, totalCents: 500_000n, invoiceCount: 2 };
    assert.equal(billingHeadline(partial), `Facturación del período: ${formatARS(500_000n)} (parcial)`);
    assert.equal(billingHeadline({ ...partial, invoiceCount: 0, totalCents: 0n }), "No hay información disponible para este período.");
    assert.equal(billingHeadline({ ...anaMonth, coverage: "SIN_DATOS", totalCents: null }), "No hay información disponible para este período.");
    // En el bot: un toque muestra el mes actual de Argentina; Cambiar período → mes anterior cambia fechas y valores.
    await useTaxpayer(ANA_WA, "Ana Gómez");
    const now = await tap(ANA_WA, "Mi resumen");
    const ym = todayAR().slice(0, 7);
    assert.match(now.text, new RegExp(`Del 01/${ym.slice(5)}/${ym.slice(0, 4)} al ${todayAR().split("-").reverse().join("/")}`));
    assert.ok(now.text.includes(billingHeadline(anaMonth)), now.text);
    await tap(ANA_WA, "Cambiar período");
    const prev = await tap(ANA_WA, "Mes anterior");
    const [py, pm] = ym.split("-").map(Number);
    const prevYm = pm === 1 ? `${py - 1}-12` : `${py}-${String(pm - 1).padStart(2, "0")}`;
    const prevData = (await getDashboardData(ana, resolveCutDate(prevYm))).periods.find((p) => p.key === "mensual")!;
    assert.match(prev.text, new RegExp(`Del 01/${prevYm.slice(5)}/${prevYm.slice(0, 4)} al `));
    assert.ok(prev.text.includes(billingHeadline(prevData)), prev.text);
    // Categoría con fecha histórica: categoría y tope de esa fecha, y el período que se evalúa.
    await say(ANA_WA, "menu");
    await tap(ANA_WA, "Categoría y límites");
    await tap(ANA_WA, "Ver otra fecha");
    const hist = await tap(ANA_WA, /^[a-z]+ \d{4}$/);
    assert.match(hist.text, /Categoría y límites de Ana Gómez al \d{2}\/\d{2}\/\d{4}[\s\S]*Período que se evalúa[\s\S]*Consulta histórica/);
    await say(ANA_WA, "menu");
  });

  await check("E5. Mi estudio reemplaza a Mis solicitudes y Hablar con el estudio; con varios contribuyentes cada uno ve solo sus pedidos", async () => {
    const anaTp = await byName("Ana Gómez");
    const martin = await byName("Martín Gómez");
    const created = await createRequest(clienteA, { taxpayerId: martin.id, topic: "OTRO", subject: "Consulta solo de Martín", body: "Prueba" }, [], botOrigin);
    assert.ok(created.ok);
    for (const [name, id] of [["Ana Gómez", anaTp.id], ["Martín Gómez", martin.id]] as const) {
      const menu = await useTaxpayer(ANA_WA, name);
      const menuText = render(lastReplies.get(ANA_WA) ?? []);
      assert.ok(!/\[Mis solicitudes\]|\[Hablar con el estudio\]/.test(menuText), menuText);
      assert.ok(menu.replies.length > 0);
      assert.match((await tap(ANA_WA, "Mi estudio")).text, /\[Nueva consulta\] \[Ver mis solicitudes\]/);
      const list = await tap(ANA_WA, "Ver mis solicitudes");
      assert.match(list.text, new RegExp(`Solicitudes recientes de ${name}`));
      const state = await conv(ANA_WA);
      const ids = Object.values(state.options).filter((o) => o.a === "s.ver").map((o) => o.v!);
      assert.ok(ids.length > 0 && ids.length <= 8);
      const rows = await prisma.serviceRequest.findMany({ where: { id: { in: ids } } });
      assert.ok(rows.every((q) => q.taxpayerId === id), `${name} ve pedidos de otro contribuyente`);
      for (const c of choicesOf(lastReplies.get(ANA_WA)!.at(-1)!).filter((c) => c.title !== "Historial completo")) assert.match(c.description ?? "", /^S-[A-Z0-9]{6} · /);
      assert.equal(ids.includes(created.ok ? created.requestId : ""), id === martin.id);
      assert.match((await tap(ANA_WA, "Historial completo")).text, /\/solicitudes\?c=/);
    }
    await useTaxpayer(ANA_WA, "Ana Gómez");
    await tap(ANA_WA, "Mi estudio");
    assert.match((await tap(ANA_WA, "Nueva consulta")).text, /¿Sobre qué es\?/);
    await say(ANA_WA, "menu");
  });

  await check("M9. texto del límite: por debajo, justo en el límite y por encima (sin importes negativos)", () => {
    const scale: ScaleInfo = { id: "s", name: "Escala", status: "VIGENTE", source: "x", validFrom: "2025-01-01", validTo: null, limits: [{ code: "A", annualLimitCents: 1_000_000n }, { code: "K", annualLimitCents: 9_000_000n }] };
    const at = (total: bigint) => {
      const m = computeMargin("A", "2020-01-01", { key: "movil12", label: "", description: "", from: "2025-11-01", to: "2026-10-31", totalCents: total, invoiceCount: 1, coverage: "COMPLETA" }, scale);
      assert.ok(m.available);
      return m;
    };
    const below = at(400_000n);
    assert.equal(limitHeadline(below), `Podés facturar ${formatARS(600_000n)} más antes de alcanzar el límite de tu categoría A.`);
    assert.match(limitDetail(below), /últimos 12 meses \(del 01\/11\/2025 al 31\/10\/2026\)[\s\S]*máximo del monotributo \(categoría K\)/);
    const exact = at(1_000_000n);
    assert.match(limitHeadline(exact), /Llegaste justo al límite/);
    const above = at(1_250_000n);
    assert.equal(limitHeadline(above), `Superaste el límite de tu categoría A por ${formatARS(250_000n)}.`);
    assert.ok(!limitText(above).includes("-$") && !limitText(above).includes("$ -"));
    const top = computeMargin("K", "2020-01-01", { key: "movil12", label: "", description: "", from: "2025-11-01", to: "2026-10-31", totalCents: 1n, invoiceCount: 1, coverage: "COMPLETA" }, scale);
    assert.ok(top.available && /la categoría más alta/.test(limitDetail(top)));
  });

  await check("M10. configuración y pedido de ayuda: estado real, una sola solicitud aunque se repita, visible para el estudio", async () => {
    // Lucía con contraseña temporal (como recién creada por el chat).
    await prisma.user.update({ where: { id: lucia.id }, data: { mustChangePassword: true, tempPasswordExpiresAt: new Date(Date.now() + 3_600_000) } });
    const setup = await getSetup(lucia);
    const item = (k: string) => setup.items.find((i) => i.key === k)!;
    assert.equal(item("clave").status, "PENDIENTE"); // sigue con la temporal
    assert.equal(item("arca").status, "NO_DISPONIBLE"); // nunca se informa como vinculada
    assert.equal(setup.nextStep?.key, "clave");
    // Por el bot: el mismo estado y el próximo paso.
    await say(LUCIA_WA, "menu");
    await tap(LUCIA_WA, "Mi cuenta");
    const conf = await tap(LUCIA_WA, "Mi configuración");
    assert.match(conf.text, /Tu configuración:[\s\S]*Conexión con ARCA: todavía no disponible[\s\S]*Próximo paso: Tu contraseña/);
    // Pedido de ayuda por el bot, y un segundo toque no crea otro.
    await tap(LUCIA_WA, "Necesito ayuda");
    const ok = await tap(LUCIA_WA, "Configurar mi cuenta");
    assert.match(ok.text, /Recibimos tu pedido de ayuda[\s\S]*no podemos asegurarte un horario/);
    await say(LUCIA_WA, "menu");
    await tap(LUCIA_WA, "Mi cuenta");
    await tap(LUCIA_WA, "Necesito ayuda");
    assert.match((await tap(LUCIA_WA, "Entrar a la web")).text, /Ya tenés un pedido de ayuda abierto/);
    assert.equal(await prisma.serviceRequest.count({ where: { createdById: lucia.id, topic: "AYUDA" } }), 1);
    // Desde la web, dos clics a la vez: una sola solicitud.
    const [a, b] = await Promise.all([requestHelp(clienteB, "WEB", "WEB", botOrigin), requestHelp(clienteB, "WEB", "WEB", botOrigin)]);
    assert.ok(a.ok && b.ok && a.requestId === b.requestId);
    assert.equal(await prisma.serviceRequest.count({ where: { createdById: clienteB.id, topic: "AYUDA" } }), 1);
    // El estudio la ve en la Bandeja con su motivo; no lleva contraseñas.
    const inbox = await listInbox(admin, {});
    const help = inbox.rows.find((r) => r.id === a.requestId);
    assert.ok(help && help.topic === "AYUDA" && /Pide una llamada: Entrar a la web/.test(help.subject));
    const body = (await prisma.requestMessage.findFirstOrThrow({ where: { requestId: a.requestId } })).body;
    assert.ok(!/contraseña:|clave fiscal:/i.test(body), body);
    assert.equal((await requestHelp(admin, "WEB", "WEB", botOrigin)).ok, false);
    // Otro cliente no ve el pedido de ayuda ajeno.
    assert.equal(await getRequestForUser(clienteA, a.requestId), null);
  });

  console.log("Piloto: constancia por WhatsApp y PDF del estudio al chat");
  await check("P1. constancia pedida por el bot → una sola solicitud del cliente → el PDF del estudio llega al mismo chat", async () => {
    await useTaxpayer(ANA_WA, "Ana Gómez");
    const before = await prisma.serviceRequest.count({ where: { createdById: clienteA.id } });
    const docsMenu = await tap(ANA_WA, "Documentos");
    // Las cuatro opciones a la vista, sin repetir título y descripción; ya no están Resumen de facturación ni Declaración.
    for (const t of ["[Constancia inscripción]", "[Comprobante de cuota]", "[Recategorización]", "[Otro documento]"]) assert.ok(docsMenu.text.includes(t), docsMenu.text);
    assert.ok(!/Resumen de facturación|Declaración o formulario/.test(docsMenu.text));
    for (const c of choicesOf(lastReplies.get(ANA_WA)!.at(-1)!)) assert.notEqual(c.title, c.description);
    // Un toque crea la solicitud y devuelve el número (sin "¿Lo pedimos?").
    const confirm = choice(ANA_WA, "Constancia inscripción");
    const sent = await send(ANA_WA, { text: confirm.title, choiceId: confirm.id }, { id: "wamid.constancia-p1" });
    assert.match(sent.text, /Listo: pedimos Constancia de inscripción para Ana Gómez\.\nNúmero de solicitud: S-[A-Z0-9]{6}/);
    assert.ok(!/¿Lo pedimos\?/.test(sent.text));
    // WhatsApp repite el mismo evento: se descarta.
    assert.equal((await send(ANA_WA, { text: confirm.title, choiceId: confirm.id }, { id: "wamid.constancia-p1" })).outcome.status, "duplicado");
    // Tocar de nuevo el mismo botón no crea otra.
    const again = await send(ANA_WA, { text: confirm.title, choiceId: confirm.id });
    assert.match(again.text, /ya no está vigente/);
    // Pedirla otra vez desde el menú devuelve la misma solicitud abierta.
    await say(ANA_WA, "menu");
    await tap(ANA_WA, "Documentos");
    assert.match((await tap(ANA_WA, "Constancia inscripción")).text, /Ya pediste Constancia de inscripción para Ana Gómez: es la solicitud S-/);
    assert.equal(await prisma.serviceRequest.count({ where: { createdById: clienteA.id } }), before + 1);
    const request = await prisma.serviceRequest.findFirstOrThrow({ where: { createdById: clienteA.id }, orderBy: { createdAt: "desc" } });
    assert.equal(request.taxpayerId, ana.id); // asociada al cliente correcto
    assert.equal(request.channel, "WHATSAPP");
    assert.match(request.subject, /Constancia de inscripción/);
    assert.ok((await listInbox(admin, {})).rows.some((r) => r.id === request.id)); // la ve el estudio

    // Nota interna con archivo: no sale nada al chat.
    const outBefore = await prisma.outboundMessage.count({ where: { requestId: request.id } });
    assert.ok((await addMessage(admin, request.id, { body: "Nota interna", visibility: "INTERNA" }, [pdfFile("interno.pdf")], botOrigin)).ok);
    assert.equal(await prisma.outboundMessage.count({ where: { requestId: request.id } }), outBefore);

    // Respuesta pública con el PDF: aviso de texto y el archivo, al mismo número.
    assert.ok((await addMessage(admin, request.id, { body: "Te adjunto la constancia", visibility: "PUBLICA" }, [pdfFile("constancia-ana.pdf")], botOrigin)).ok);
    const notices = await prisma.outboundMessage.findMany({ where: { requestId: request.id }, orderBy: { createdAt: "asc" } });
    const text = notices.find((n) => !n.payload)!;
    const doc = notices.find((n) => n.payload?.includes('"document"'))!;
    assert.match(text.body, /Te mando el archivo acá abajo/);
    assert.equal(doc.address, ANA_WA);
    assert.equal(doc.body, "📎 constancia-ana.pdf");
    assert.equal(doc.status, "SIMULADO");
    const payload = JSON.parse(doc.payload!);
    const document = await prisma.document.findUniqueOrThrow({ where: { id: payload.documentId } });
    assert.equal(document.visibility, "CLIENTE");
    assert.ok(!notices.some((n) => n.body.includes("interno.pdf")));
  });

  await check("P3. si falla el envío del PDF, el estudio lo reintenta: misma solicitud, mismo envío, estado actualizado", async () => {
    const request = await prisma.serviceRequest.findFirstOrThrow({ where: { createdById: clienteA.id, subject: "Pido: Constancia de inscripción" } });
    const requestsBefore = await prisma.serviceRequest.count();
    // El estudio adjunta el PDF y marca resuelta en el mismo paso.
    assert.ok((await addMessage(admin, request.id, { body: "Va la constancia actualizada", visibility: "PUBLICA", newStatus: "RESUELTA" }, [pdfFile("constancia-2.pdf")], botOrigin)).ok);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "RESUELTA");
    const row = await prisma.outboundMessage.findFirstOrThrow({ where: { requestId: request.id, body: "📎 constancia-2.pdf" } });
    await prisma.outboundMessage.update({ where: { id: row.id }, data: { status: "FALLIDO", error: "Meta no respondió (simulado)" } });
    // Otro estudio no puede reintentarlo.
    assert.equal((await retryNotice(otherAdmin, row.id, readDocumentBytes)).ok, false);
    const retried = await retryNotice(admin, row.id, readDocumentBytes, simulatorTransport);
    assert.ok(retried.ok, retried.message);
    const after = await prisma.outboundMessage.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(after.status, "SIMULADO");
    assert.equal(after.attempts, 2);
    assert.equal(after.address, ANA_WA); // al chat correcto
    assert.equal(await prisma.serviceRequest.count(), requestsBefore);
    assert.equal(await prisma.outboundMessage.count({ where: { requestId: request.id, body: "📎 constancia-2.pdf" } }), 1);
    // Ya entregado: no se reenvía.
    assert.match((await retryNotice(admin, row.id, readDocumentBytes, simulatorTransport)).message, /ya se había entregado/);
  });

  await check("P2. el transporte recibe el archivo real; sin soporte de archivos queda pendiente (no se finge la entrega)", async () => {
    const request = await prisma.serviceRequest.findFirstOrThrow({ where: { createdById: clienteA.id, channel: "WHATSAPP" }, orderBy: { createdAt: "desc" } });
    const sentDocs: { to: string; fileName: string; size: number; caption?: string }[] = [];
    const capturing: MessagingTransport = {
      name: "DOBLE",
      send: async () => ({ status: "ENVIADO", providerId: "wamid.texto" }),
      sendDocument: async (to, d) => {
        sentDocs.push({ to, fileName: d.fileName, size: d.bytes.length, caption: d.caption });
        return { status: "ENVIADO", providerId: "wamid.doc" };
      },
    };
    const bytes = pdfBytes("doble");
    await notifyRequestReply(request, capturing, [{ id: "doc-doble", fileName: "doble.pdf", mimeType: "application/pdf", bytes }]);
    assert.deepEqual(sentDocs, [{ to: ANA_WA, fileName: "doble.pdf", size: bytes.length, caption: `${requestCode(request.id)} · ${request.subject}` }]);
    const row = await prisma.outboundMessage.findFirstOrThrow({ where: { requestId: request.id, body: "📎 doble.pdf" } });
    assert.equal(row.status, "ENVIADO");
    assert.equal(row.providerId, "wamid.doc");
    const textOnly: MessagingTransport = { name: "SOLO_TEXTO", send: async () => ({ status: "ENVIADO" }) };
    await notifyRequestReply(request, textOnly, [{ id: "doc-2", fileName: "otro.pdf", mimeType: "application/pdf", bytes }]);
    const pending = await prisma.outboundMessage.findFirstOrThrow({ where: { requestId: request.id, body: "📎 otro.pdf" } });
    assert.equal(pending.status, "PENDIENTE");
    assert.match(pending.error ?? "", /no puede mandar archivos/);
  });

  console.log("Ingreso con CUIT o DNI, confirmación por WhatsApp, correo real y planes");
  await check("el ingreso acepta correo, CUIT o DNI (con puntos y guiones) y rechaza lo demás", () => {
    assert.deepEqual(parseLoginIdentifier(" Ana@Ejemplo.com "), { kind: "EMAIL", value: "ana@ejemplo.com" });
    assert.deepEqual(parseLoginIdentifier("20-00000003-6"), { kind: "CUIT", value: "20000000036" });
    assert.deepEqual(parseLoginIdentifier("12.345.678"), { kind: "DNI", value: "12345678" });
    assert.deepEqual(parseLoginIdentifier("1234567"), { kind: "DNI", value: "01234567" });
    for (const bad of ["", "hola", "123", "123456789", "ana@", "20-0000000-36x"]) assert.equal(parseLoginIdentifier(bad), null, bad);
  });
  await check("por CUIT o DNI solo aparecen clientes con acceso aprobado (un pedido sin aprobar no alcanza)", async () => {
    const bruno = await prisma.user.findUniqueOrThrow({ where: { email: "cliente.b@contadorsmart.local" } });
    const byCuit = await findLoginCandidates({ kind: "CUIT", value: "20000000036" });
    assert.deepEqual(byCuit.map((u) => u.id), [bruno.id]);
    const byDni = await findLoginCandidates({ kind: "DNI", value: "00000003" });
    assert.ok(byDni.some((u) => u.id === bruno.id));
    assert.ok(byDni.every((u) => u.role === "CLIENTE"));
    // CUIT declarado en un pedido pendiente: no sirve para ingresar.
    const pend = await prisma.accessRequest.findFirst({ where: { status: "PENDIENTE" } });
    if (pend) {
      const approved = await prisma.taxpayerAccess.count({ where: { userId: pend.userId, status: "APROBADO", taxpayer: { cuit: pend.cuit } } });
      const found = await findLoginCandidates({ kind: "CUIT", value: pend.cuit });
      if (!approved) assert.ok(!found.some((u) => u.id === pend.userId), "no debe entrar por un pedido sin aprobar");
    }
    assert.deepEqual(await findLoginCandidates({ kind: "CUIT", value: "20999999990" }), []);
  });
  await check("registro web: se confirma mandando el código por WhatsApp desde el celular y queda vinculado", async () => {
    const r = await registerUser({ name: "Web Wpp", email: "web.wpp@ejemplo.com", phone: "+54 11 5555-7777", password: "Prueba1234!" }, "http://localhost");
    assert.ok(r.ok);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "web.wpp@ejemplo.com" } });
    assert.equal(u.emailVerifiedAt, null);
    const { code } = await createWebLinkCode({ id: u.id, studyId: u.studyId });
    const WEB_WPP = "+5491155557777";
    const reply = await say(WEB_WPP, code);
    assert.match(reply.text, /quedó confirmada/);
    assert.equal(await prisma.channelLink.count({ where: { userId: u.id, status: "ACTIVO" } }), 1);
    assert.equal(await prisma.linkCode.count({ where: { userId: u.id, usedAt: null } }), 0); // un solo uso
  });
  await check("correo real: con SMTP configurado sale por el transporte, guarda la copia y un error no corta el flujo", async () => {
    const sent: { to?: unknown; subject?: unknown; text?: unknown; from?: unknown }[] = [];
    const saved = { host: process.env.SMTP_HOST, user: process.env.SMTP_USER, pass: process.env.SMTP_PASS, from: process.env.MAIL_FROM };
    Object.assign(process.env, { SMTP_HOST: "smtp.prueba.local", SMTP_USER: "u", SMTP_PASS: "p", MAIL_FROM: "ContadorIA <no-responder@contadoria.co>" });
    try {
      assert.equal(smtpConfigured(), true);
      assert.equal(mailReachesPeople(), true);
      let fail = false;
      setMailTransportForTests({
        sendMail: async (m: Record<string, unknown>) => {
          if (fail) throw new Error("conexión rechazada");
          sent.push(m);
          return {};
        },
      } as unknown as Parameters<typeof setMailTransportForTests>[0]);
      await mail.send({ to: "destino@ejemplo.com", subject: "Prueba SMTP", body: "Hola" });
      assert.deepEqual(sent.map((m) => [m.to, m.subject, m.text, m.from]), [["destino@ejemplo.com", "Prueba SMTP", "Hola", "ContadorIA <no-responder@contadoria.co>"]]);
      assert.ok(await prisma.outboxEmail.findFirst({ where: { to: "destino@ejemplo.com", subject: "Prueba SMTP" } }));
      fail = true;
      await mail.send({ to: "destino@ejemplo.com", subject: "Prueba con falla", body: "Hola" }); // no tira error
    } finally {
      setMailTransportForTests(null);
      for (const [k, v] of [["SMTP_HOST", saved.host], ["SMTP_USER", saved.user], ["SMTP_PASS", saved.pass], ["MAIL_FROM", saved.from]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
  await check("planes: solo el estudio los arma, nombres únicos, un solo plan por defecto y no se borra uno en uso", async () => {
    assert.equal((await savePlan(clienteA, { name: "X", description: "", modules: [], isDefault: false })).ok, false);
    assert.equal((await savePlan(admin, { name: "", description: "", modules: [], isDefault: false })).ok, false);
    assert.equal((await savePlan(admin, { name: "Sin factura", description: "", modules: ["NO_EXISTE"], isDefault: false })).ok, false);
    const r = await savePlan(admin, { name: "Sin factura", description: "Prueba", modules: ["MOVIMIENTOS", "CATEGORIA", "WHATSAPP", "SOLICITUDES"], isDefault: false });
    assert.ok(r.ok, r.message);
    assert.equal((await savePlan(admin, { name: "Sin factura", description: "", modules: [], isDefault: false })).ok, false); // repetido
    const plan = await prisma.plan.findFirstOrThrow({ where: { studyId: admin.studyId, name: "Sin factura" } });
    assert.deepEqual(parseModules(plan.modules), ["MOVIMIENTOS", "CATEGORIA", "SOLICITUDES", "WHATSAPP"]);
    // Otro estudio no lo ve ni lo asigna.
    assert.equal((await listPlans(otherAdmin)).some((p) => p.id === plan.id), false);
    assert.equal((await assignPlan(otherAdmin, clienteA.id, plan.id)).ok, false);
    assert.equal((await assignPlan(admin, admin.id, plan.id)).ok, false); // el estudio ve todo
    assert.ok((await assignPlan(admin, clienteA.id, plan.id)).ok);
    assert.equal((await deletePlan(admin, plan.id)).ok, false); // tiene un cliente
    // Un solo plan por defecto.
    const d = await savePlan(admin, { name: "Defecto prueba", description: "", modules: ["DOCUMENTOS"], isDefault: true });
    assert.ok(d.ok);
    assert.equal(await prisma.plan.count({ where: { studyId: admin.studyId, isDefault: true } }), 1);
    assert.ok(await prisma.auditEvent.findFirst({ where: { action: "PLAN_ASSIGNED", entityId: clienteA.id } }));
  });
  await check("planes: el cliente ve los módulos de su plan (o del plan por defecto); el estudio, todo", async () => {
    assert.deepEqual((await getUserModules(admin)).modules.length, 7);
    const a = await getUserModules(clienteA);
    assert.equal(a.plan?.name, "Sin factura");
    assert.equal(await hasModule(clienteA, "FACTURACION"), false);
    assert.equal(await hasModule(clienteA, "CATEGORIA"), true);
    const b = await asCurrentUser("cliente.b@contadorsmart.local");
    assert.equal((await getUserModules(b)).plan?.name, "Defecto prueba"); // sin plan asignado → por defecto
    assert.deepEqual((await getUserModules(b)).modules, ["DOCUMENTOS"]);
  });
  await check("planes en WhatsApp: el menú oculta lo que no incluye, un botón viejo no lo abre y sin el asistente se avisa", async () => {
    await say(ANA_WA, "menu");
    const menu = render(lastReplies.get(ANA_WA) ?? []);
    assert.ok(!/\[Facturación\]/.test(menu), menu);
    assert.ok(/\[Categoría y límites\]/.test(menu), menu);
    const old = await send(ANA_WA, { text: "Facturación", choiceId: "m.fact" });
    assert.ok(!/Preparar factura/.test(old.text));
    const plan = await prisma.plan.findFirstOrThrow({ where: { studyId: admin.studyId, name: "Sin factura" } });
    await prisma.plan.update({ where: { id: plan.id }, data: { modules: JSON.stringify(["MOVIMIENTOS"]) } });
    const blocked = await say(ANA_WA, "menu");
    assert.match(blocked.text, /no incluye el asistente de WhatsApp/);
    // Se deja todo como estaba para las pruebas que siguen.
    await assignPlan(admin, clienteA.id, null);
    await prisma.plan.deleteMany({ where: { studyId: admin.studyId, name: { in: ["Sin factura", "Defecto prueba"] } } });
    await prisma.plan.updateMany({ where: { studyId: admin.studyId, name: "Completo" }, data: { isDefault: true } });
    assert.equal((await getUserModules(clienteA)).modules.length, 7);
  });

  console.log("Factura C con ARCA (WSFEv1): doble de prueba que imita a ARCA (no habla con ARCA)");
  {
    /** Doble de WSFEv1: numeración correlativa por punto de venta, rechazo por número fuera de orden, respuestas perdidas. */
    type Stored = { number: number; cae: string; due: string; totalCents: bigint; docNumber: string; date: string };
    const stores = new Map<number, Map<number, Stored>>();
    const storeOf = (type: number) => stores.get(type) ?? stores.set(type, new Map()).get(type)!;
    const fake = {
      store: storeOf(11),
      calls: 0,
      requests: [] as CaeRequest[],
      lose: null as null | "despues" | "antes", // "despues": autoriza y se pierde la respuesta; "antes": no llega a ARCA
      reject: null as null | { code: string; msg: string },
      delayMs: 0,
    };
    const last = (type = 11) => Math.max(0, ...storeOf(type).keys());
    const client: WsfeClient = {
      env: "HOMOLOGACION",
      async lastAuthorized(_cuit, _pv, type) {
        return last(type);
      },
      async requestCae(_cuit, req) {
        fake.calls += 1;
        fake.requests.push(req);
        if (fake.delayMs) await new Promise((r) => setTimeout(r, fake.delayMs));
        if (fake.lose === "antes") throw new ArcaError("ARCA no respondió (simulado).", "TECNICO", "red");
        if (fake.reject) return { result: "R", errors: [fake.reject], observations: [] };
        if (req.number !== last(req.cbteType) + 1) return { result: "R", errors: [{ code: "10016", msg: "El numero no se corresponde con el proximo a autorizar" }], observations: [] };
        const stored = { number: req.number, cae: `7${String(req.number).padStart(13, "0")}`, due: addDaysYmd(req.date, 10), totalCents: req.totalCents, docNumber: req.docNumber, date: req.date };
        storeOf(req.cbteType).set(req.number, stored);
        if (fake.lose === "despues") throw new ArcaError("Se cortó la conexión (simulado).", "TECNICO", "red");
        return { result: "A", cae: stored.cae, caeDueDate: stored.due, observations: [] };
      },
      async consult(_cuit, _pv, type, number) {
        const s = storeOf(type).get(number);
        return s ? { number, cae: s.cae, caeDueDate: s.due, totalCents: s.totalCents, docNumber: s.docNumber, date: s.date, result: "A" } : null;
      },
    };
    const anaTp = await byName("Ana Gómez");
    const anaUser = await asCurrentUser("cliente.a@contadorsmart.local");
    const draftFor = async (amount: string, name = "Cliente ARCA SRL") => {
      const d = await saveDraft(anaUser, anaTp.id, {
        issueDate: todayAR(),
        recipientMode: "nuevo",
        recipientId: "",
        recipientName: name,
        docType: "CUIT",
        docNumber: validCuit("3070707070"),
        taxCondition: "RESPONSABLE_INSCRIPTO",
        saveRecipient: false,
        items: [{ description: "Servicio de diseño", quantity: "1", unitPrice: amount }],
      });
      assert.ok(d.ok && d.invoiceId, JSON.stringify(d));
      return d.invoiceId!;
    };
    let keySeq = 0;
    const emit = (id: string) => emitInvoice(anaUser, id, `wsfe-prueba-${keySeq++}-${Date.now()}`, false);
    setWsfeForTests({ client, pointOfSale: 3, cuits: [anaTp.cuit], concept: 2 });
    let keptAuthorized = "";
    try {
      await check("W1. factura C autorizada en homologación: CAE, vencimiento, punto de venta y número guardados; PDF con el CAE", async () => {
        const id = await draftFor("12500,50");
        const r = await emit(id);
        assert.ok(r.ok, r.message);
        assert.match(r.message, /^Factura de prueba autorizada en homologación: C 00003-00000001\. CAE de prueba 70000000000001, vence el \d{2}\/\d{2}\/\d{4}\. Sin validez fiscal\.$/);
        const inv = await prisma.invoice.findUniqueOrThrow({ where: { id } });
        assert.equal(inv.status, "AUTORIZADO");
        assert.equal(inv.pointOfSale, 3);
        assert.equal(inv.number, 1);
        assert.equal(inv.cae, "70000000000001");
        assert.equal(inv.caeDueDate, addDaysYmd(todayAR(), 10));
        assert.equal(inv.arcaEnv, "HOMOLOGACION");
        const req = fake.requests.at(-1)!;
        assert.equal(req.docType, 80);
        assert.equal(req.receiverVatCondition, 1);
        assert.equal(req.totalCents, 1_250_050n);
        assert.equal(req.cbteType, 11);
        const xml = caeRequestXml(req);
        assert.match(xml, /<ar:ImpTotal>12500\.50<\/ar:ImpTotal><ar:ImpTotConc>0\.00<\/ar:ImpTotConc><ar:ImpNeto>12500\.50<\/ar:ImpNeto>/);
        assert.ok(xml.indexOf("<ar:MonCotiz>") < xml.indexOf("<ar:CondicionIVAReceptorId>"));
        const pdf = await buildInvoicePdf((await getAuthorizedInvoice(anaUser, id))!);
        assert.ok(pdf.length > 1000);
        // No cuenta como ingreso real (homologación).
        assert.ok(!COUNTED_INVOICE_STATUSES.includes("AUTORIZADO"));
      });
      await check("W1b. fecha anterior a la última autorizada: no se pide el CAE, vuelve a borrador con la fecha mínima y la pantalla la avisa", async () => {
        const { arcaMinDate } = await import("@/modules/billing/mode");
        const min = await arcaMinDate(anaTp.id, anaTp.cuit);
        assert.ok(min && min.date === todayAR(), JSON.stringify(min));
        const d = await saveDraft(anaUser, anaTp.id, {
          issueDate: addDaysYmd(todayAR(), -1),
          recipientMode: "nuevo",
          recipientId: "",
          recipientName: "Cliente con fecha vieja SRL",
          docType: "CUIT",
          docNumber: validCuit("3070707070"),
          taxCondition: "RESPONSABLE_INSCRIPTO",
          saveRecipient: false,
          items: [{ description: "Servicio", quantity: "1", unitPrice: "1500000" }],
        });
        assert.ok(d.ok && d.invoiceId, JSON.stringify(d));
        const calls = fake.calls;
        const r = await emit(d.invoiceId!);
        assert.equal(r.ok, false);
        assert.match(r.message, /anterior a la de la última factura autorizada.*No se pidió el CAE/s);
        assert.equal(fake.calls, calls); // no llegó a ARCA
        const back = await prisma.invoice.findUniqueOrThrow({ where: { id: d.invoiceId! } });
        assert.equal(back.status, "BORRADOR");
        assert.equal(back.number, null);
        assert.equal(back.cae, null);
        // Queda como borrador (no consume número): las pruebas siguientes esperan la numeración correlativa.
      });
      await check("W2. rechazo de ARCA: queda rechazada con el motivo y el número no se consume", async () => {
        fake.reject = { code: "10015", msg: "Documento del receptor inválido (simulado)" };
        const id = await draftFor("1000");
        const r = await emit(id);
        fake.reject = null;
        assert.equal(r.ok, false);
        assert.match(r.message, /ARCA rechazó la factura: 10015 Documento del receptor inválido/);
        const inv = await prisma.invoice.findUniqueOrThrow({ where: { id } });
        assert.equal(inv.status, "RECHAZADO");
        assert.equal(inv.number, null);
        const next = await emit(await draftFor("1000"));
        assert.match(next.message, /autorizada en homologación: C 00003-00000002./);
      });
      await check("W3. se perdió la respuesta pero ARCA la autorizó: queda pendiente y al reintentar se consulta (no se emite dos veces)", async () => {
        fake.lose = "despues";
        const id = await draftFor("2000");
        const r = await emit(id);
        fake.lose = null;
        assert.equal(r.ok, false);
        assert.match(r.message, /pudo haber quedado autorizada/);
        const pending = await prisma.invoice.findUniqueOrThrow({ where: { id } });
        assert.equal(pending.status, "PENDIENTE_VERIFICACION");
        assert.equal(pending.number, 3);
        const callsBefore = fake.calls;
        const again = await emit(id); // reintentar = primero consultar
        assert.ok(again.ok, again.message);
        assert.match(again.message, /estaba autorizada: no se volvió a emitir/);
        assert.equal(fake.calls, callsBefore);
        const done = await prisma.invoice.findUniqueOrThrow({ where: { id } });
        assert.equal(done.status, "AUTORIZADO");
        assert.equal(done.cae, fake.store.get(3)!.cae);
      });
      await check("W4. se perdió el pedido y ARCA no la tiene: Verificar la vuelve a borrador y se emite con el mismo número", async () => {
        fake.lose = "antes";
        const id = await draftFor("3000");
        await emit(id);
        fake.lose = null;
        assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id } })).status, "PENDIENTE_VERIFICACION");
        const v = await verifyInvoice(anaUser, id);
        assert.match(v.message, /ARCA no tiene autorizado el número 4\. La factura volvió a borrador/);
        assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id } })).status, "BORRADOR");
        const r = await emit(id);
        assert.match(r.message, /autorizada en homologación: C 00003-00000004./);
        // Otro usuario sin acceso no puede verificar.
        assert.equal((await verifyInvoice(clienteB, id)).ok, false);
      });
      await check("W5. dos emisiones simultáneas para el mismo emisor y punto de venta: números correlativos, ninguna rechazada", async () => {
        fake.delayMs = 150;
        const [a, b] = [await draftFor("4000"), await draftFor("5000")];
        const results = await Promise.all([emit(a), emit(b)]);
        fake.delayMs = 0;
        assert.ok(results.every((r) => r.ok), JSON.stringify(results));
        const nums = (await prisma.invoice.findMany({ where: { id: { in: [a, b] } } })).map((i) => i.number).sort();
        assert.deepEqual(nums, [5, 6]);
        assert.equal(await prisma.arcaLock.count(), 0); // el bloqueo se libera
      });
      await check("W6. por el bot: datos del emisor al inicio, confirmación antes de emitir y resultado con CAE", async () => {
        await useTaxpayer(ANA_WA, "Ana Gómez");
        assert.match((await tap(ANA_WA, "Facturación")).text, /ARCA homologación: CAE de prueba, sin validez fiscal/);
        const start = await tap(ANA_WA, "Preparar factura");
        assert.match(start.text, /Emisor: Ana Gómez · CUIT 27-00000001-4 · Inicio de actividad: \d{2}\/\d{2}\/\d{4}[\s\S]*CAE de prueba a ARCA en homologación \(punto de venta 3\)/);
        await tap(ANA_WA, "Sí, continuar");
        await tap(ANA_WA, "Nuevo receptor");
        await tap(ANA_WA, "Sin CUIT");
        await tap(ANA_WA, "Sin identificar");
        await say(ANA_WA, "Consumidor final");
        await tap(ANA_WA, "Solo esta vez");
        await tap(ANA_WA, "Confirmar y seguir");
        await tap(ANA_WA, "Servicio de diseño");
        await tap(ANA_WA, "1");
        await say(ANA_WA, "7000");
        await tap(ANA_WA, "Continuar");
        const summary = await tap(ANA_WA, /^Hoy/);
        assert.match(summary.text, /Confirmar pide un CAE de prueba a ARCA en homologación[\s\S]*\[Confirmar y pedir CAE\]/);
        const done = await tap(ANA_WA, "Confirmar y pedir CAE");
        assert.match(done.text, /Factura de prueba autorizada en homologación[\s\S]*CAE de prueba 7\d{13}[\s\S]*\/pdf/);
        // El PDF va adjunto en el mismo chat, con epígrafe de prueba, y se ofrece reenviarlo.
        const pdfMsg = done.replies.find((m) => m.kind === "invoicePdf");
        assert.ok(pdfMsg && pdfMsg.kind === "invoicePdf", done.text);
        assert.match(pdfMsg.text, /^Factura de prueba autorizada en homologación · C 00003-\d{8} · sin validez fiscal$/);
        assert.ok(hasChoice(ANA_WA, "Reenviar PDF"));
        assert.equal(fake.requests.at(-1)!.docType, 99);
        assert.equal(fake.requests.at(-1)!.receiverVatCondition, 5);
      });
      await check("W10. solo suman las facturas autorizadas en PRODUCCIÓN (según su registro); las de homologación nunca", async () => {
        const monthly = async () => (await getDashboardData(anaTp, todayAR())).periods.find((p) => p.key === "mensual")!.totalCents ?? 0n;
        const id = await draftFor("4321");
        const before = await monthly();
        assert.ok((await emit(id)).ok);
        assert.equal(await monthly(), before, "homologación no suma");
        const inv = await prisma.invoice.findUniqueOrThrow({ where: { id } });
        assert.equal(isCountedInvoice(inv), false);
        // La misma factura, si hubiera sido autorizada en producción, suma (tablero, movimientos y bot usan el mismo criterio).
        await prisma.invoice.update({ where: { id }, data: { arcaEnv: "PRODUCCION" } });
        try {
          assert.equal(isCountedInvoice({ ...inv, arcaEnv: "PRODUCCION" }), true);
          assert.equal(await monthly(), before + inv.amountCents);
          const rows = (await getInvoices(anaTp.id, inv.issueDate, inv.issueDate)).filter((i) => isCountedInvoice(i));
          assert.ok(rows.some((r) => r.id === id));
        } finally {
          await prisma.invoice.update({ where: { id }, data: { arcaEnv: "HOMOLOGACION" } });
        }
        assert.equal(isCountedInvoice({ status: "BORRADOR", arcaEnv: "PRODUCCION" }), false);
        assert.equal(isCountedInvoice({ status: "RECHAZADO", arcaEnv: "PRODUCCION" }), false);
      });
      await check("W9. PDF adjunto por WhatsApp: se arma desde lo guardado, reenviarlo no pide otro CAE y si falla se avisa con el enlace", async () => {
        const docs: { fileName: string; mimeType: string; bytes: Uint8Array; caption?: string }[] = [];
        const ok: MessagingTransport = { name: "PRUEBA", send: async () => ({ status: "ENVIADO" }), sendDocument: async (_to, d) => (docs.push(d), { status: "ENVIADO" }) };
        const callsBefore = fake.calls;
        const again = await tap(ANA_WA, "Reenviar PDF", { transport: ok });
        assert.equal(fake.calls, callsBefore, "reenviar no pide otro CAE");
        assert.equal(docs.length, 1, again.text);
        assert.match(docs[0].fileName, /^factura-homologacion-C-00003-\d{8}\.pdf$/);
        assert.equal(docs[0].mimeType, "application/pdf");
        assert.equal(Buffer.from(docs[0].bytes.slice(0, 5)).toString(), "%PDF-");
        assert.match(docs[0].caption ?? "", /de prueba autorizada en homologación/);
        // El período de servicios informado a ARCA quedó guardado para imprimirlo.
        const inv = await prisma.invoice.findFirstOrThrow({ where: { taxpayerId: anaTp.id, status: "AUTORIZADO" }, orderBy: { issuedAt: "desc" } });
        assert.equal(inv.serviceFrom, `${todayAR().slice(0, 7)}-01`);
        assert.equal(inv.serviceTo, todayAR());
        // Falla el adjunto: queda registrado y se avisa en el chat con el enlace y cómo reintentar.
        const broken: MessagingTransport = { name: "PRUEBA", send: async () => ({ status: "ENVIADO" }), sendDocument: async () => ({ status: "FALLIDO", error: "HTTP 400 (simulado)" }) };
        await tap(ANA_WA, "Reenviar PDF", { transport: broken });
        const rows = await prisma.outboundMessage.findMany({ where: { address: ANA_WA }, orderBy: { createdAt: "desc" }, take: 4 });
        assert.ok(rows.some((r) => r.status === "FALLIDO" && r.body.startsWith("📎")), JSON.stringify(rows.map((r) => [r.status, r.body])));
        assert.ok(rows.some((r) => /No pude adjuntar el PDF[\s\S]*Reenviar PDF[\s\S]*\/facturas\/.+\/pdf/.test(r.body)));
        assert.equal(fake.calls, callsBefore);
        // Un número que no está vinculado a quien tiene acceso no recibe el archivo.
        const msg = { kind: "invoicePdf" as const, text: "x", invoiceId: inv.id, url: "u" };
        assert.equal((await sendInvoicePdf(BRUNO_WA, msg, ok)).status, "FALLIDO");
        assert.equal(docs.length, 1);
      });
      await check("W7. nota de crédito de una factura con CAE: se pide a ARCA (tipo 13) con la factura asociada y numeración propia", async () => {
        const id = await draftFor("8000");
        assert.ok((await emit(id)).ok);
        const inv = await prisma.invoice.findUniqueOrThrow({ where: { id } });
        const r = await createCreditNote(anaUser, id, "Se facturó dos veces", `wsfe-nc-${Date.now()}`);
        assert.ok(r.ok, r.message);
        assert.match(r.message, /Nota de crédito de prueba autorizada en homologación: NC C 00003-00000001/);
        const req = fake.requests.at(-1)!;
        assert.equal(req.cbteType, 13);
        assert.equal(req.totalCents, inv.amountCents);
        assert.deepEqual(req.associated, { type: 11, pointOfSale: 3, number: inv.number, cuit: anaTp.cuit, date: inv.issueDate });
        const xml = caeRequestXml(req);
        assert.match(xml, /<ar:CbtesAsoc><ar:CbteAsoc><ar:Tipo>11<\/ar:Tipo><ar:PtoVta>3<\/ar:PtoVta><ar:Nro>\d+<\/ar:Nro><ar:Cuit>\d{11}<\/ar:Cuit><ar:CbteFch>\d{8}<\/ar:CbteFch><\/ar:CbteAsoc><\/ar:CbtesAsoc>/);
        assert.ok(xml.indexOf("<ar:CondicionIVAReceptorId>") < xml.indexOf("<ar:CbtesAsoc>"));
        const nc = await prisma.invoice.findFirstOrThrow({ where: { creditForId: id } });
        assert.equal(nc.status, "AUTORIZADO");
        assert.equal(nc.invoiceType, "NC");
        // La factura sigue con su número; la próxima factura sigue su propia secuencia.
        const nextNumber = String(inv.number! + 1).padStart(8, "0");
        assert.match((await emit(await draftFor("100"))).message, new RegExp(`autorizada en homologación: C 00003-${nextNumber}\.`));
        // Una factura de ARCA guardada para probar la nota de crédito sin conexión.
        keptAuthorized = await draftFor("900");
        assert.ok((await emit(keptAuthorized)).ok);
      });
    } finally {
      setWsfeForTests(undefined);
    }
    await check("W8. sin conexión con ARCA no se emite la nota de crédito de una factura con CAE (no se simula)", async () => {
      const r = await createCreditNote(anaUser, keptAuthorized, "Importe equivocado", `wsfe-nc-sin-${Date.now()}`);
      assert.equal(r.ok, false);
      assert.match(r.message, /conexión con ARCA no está activa/);
      assert.equal(await prisma.invoice.count({ where: { creditForId: keptAuthorized } }), 0);
    });
  }

  console.log("ARCA: consulta al padrón en el alta y ficha compartida (padrón simulado: no habla con ARCA)");
  const PAULA_WA = "+5491155550201";
  const paulaCuit = validCuit("2735123456"); // dígitos 3 y 4 = "35": el simulador lo da como monotributista verificado
  await check("A1. alta con CUIT verificado: misma categoría y fecha en el bot y en la ficha; se pide solo el día de inicio y queda guardado", async () => {
    setPadronConsultantForTests(simulatedPadron);
    try {
      await say(PAULA_WA, "hola, quiero darme de alta");
      await tap(PAULA_WA, "Empezar");
      await say(PAULA_WA, "Paula Verificada");
      await say(PAULA_WA, "paula.arca@ejemplo.com");
      const r = await say(PAULA_WA, paulaCuit);
      assert.match(r.text, /Consulté tu CUIT[\s\S]*Inscripción y categoría verificadas: Monotributo, categoría [A-D][\s\S]*DEMO: padrón simulado[\s\S]*A qué te dedicás/);
      const ask = await say(PAULA_WA, "Diseño");
      assert.match(ask.text, /ARCA informa que empezaste tu actividad en abril 2023, pero no dice el día/);
      assert.match((await say(PAULA_WA, "31")).text, /Ese día no existe en abril 2023/);
      assert.match((await say(PAULA_WA, "7")).text, /Inicio de actividad: 07\/04\/2023/);
      const done = await tap(PAULA_WA, "Crear mi cuenta");
      assert.match(done.text, /Tu situación en ARCA:\nInscripción y categoría verificadas/);
      const tp = await prisma.taxpayer.findFirstOrThrow({ where: { cuit: paulaCuit, studyId: admin.studyId } });
      assert.equal(tp.startDate, "2023-04-07");
      assert.equal(tp.categoryCode, null); // la categoría registrada la sigue cargando el estudio
      const view = await getPadronView(admin.studyId, paulaCuit);
      assert.equal(view.last!.status, PADRON_STATUS.VERIFICADO);
      assert.equal(view.last!.source, "SIMULADO");
      // Lo que ve la ficha de la web (padronLines) aparece igual en el bot: misma fila, misma categoría y fecha.
      await say(PAULA_WA, "menu");
      const cat = await tap(PAULA_WA, "Categoría y límites");
      for (const line of padronLines(view)) assert.ok(cat.text.includes(`ARCA · ${line}`), `${line}\n---\n${cat.text}`);
      assert.equal(await prisma.padronCheck.count({ where: { cuit: paulaCuit } }), 1); // la consulta del alta se reutilizó
    } finally {
      setPadronConsultantForTests(undefined);
    }
  });
  await check("A2. si ARCA se cae: 'Verificación pendiente', se conserva el último dato verificado y se reintenta (bot y web)", async () => {
    const tp = await prisma.taxpayer.findFirstOrThrow({ where: { cuit: paulaCuit, studyId: admin.studyId } });
    const paula = await asCurrentUser("paula.arca@ejemplo.com");
    // La consulta del alta es de hace instantes: se la "envejece" para que "Actualizar" vuelva a consultar.
    await prisma.padronCheck.updateMany({ where: { cuit: paulaCuit }, data: { checkedAt: new Date(Date.now() - 5 * 60_000) } });
    const verifiedBefore = (await getPadronView(admin.studyId, paulaCuit)).verified!;
    setPadronConsultantForTests({ source: "ARCA_HOMOLOGACION", consult: async () => { throw new ArcaError("ARCA no respondió.", "TECNICO", "red"); } });
    try {
      await say(PAULA_WA, "menu");
      await tap(PAULA_WA, "Categoría y límites");
      const failed = await tap(PAULA_WA, "Actualizar desde ARCA");
      assert.match(failed.text, /Verificación pendiente: no pudimos consultar ARCA[\s\S]*Último dato verificado: Monotributo, categoría/);
      assert.ok(!/Motivo:/.test(failed.text)); // el detalle técnico lo ve solo el estudio
      const view = await getPadronView(admin.studyId, paulaCuit);
      assert.equal(view.last!.status, PADRON_STATUS.PENDIENTE);
      assert.equal(view.verified!.id, verifiedBefore.id);
      assert.match(padronLines(view, { staff: true }).join("\n"), /Motivo: ARCA no respondió/);
      // Un doble toque enseguida no vuelve a consultar.
      const again = await refreshTaxpayerPadron(paula, tp.id, "WEB");
      assert.ok(again.ok && again.reused);
      // Pasado el momento, se reintenta y vuelve a quedar verificado.
      setPadronConsultantForTests(simulatedPadron);
      await prisma.padronCheck.updateMany({ where: { cuit: paulaCuit, status: PADRON_STATUS.PENDIENTE }, data: { checkedAt: new Date(Date.now() - 60_000) } });
      const ok = await tap(PAULA_WA, "Reintentar");
      assert.match(ok.text, /Inscripción y categoría verificadas: Monotributo/);
      // Sin acceso al contribuyente no se puede consultar desde su ficha.
      const denied = await refreshTaxpayerPadron(clienteB, tp.id, "WEB");
      assert.equal(denied.ok, false);
      const setup = await getSetup(paula);
      assert.equal(setup.items.find((i) => i.key === "arca")!.status, "LISTO");
      assert.match(setup.items.find((i) => i.key === "arca")!.detail, /las facturas son simuladas/);
    } finally {
      setPadronConsultantForTests(undefined);
    }
  });
  await check("A3. alta con el CUIT de otro cliente: se consulta pero no se muestra nada de ARCA ni de su ficha", async () => {
    setPadronConsultantForTests(simulatedPadron);
    try {
      const W = "+5491155550202";
      await say(W, "hola, quiero darme de alta");
      await tap(W, "Empezar");
      await say(W, "Intruso Prueba");
      await say(W, "intruso.arca@ejemplo.com");
      const r = await say(W, elena.cuit);
      assert.match(r.text, /A qué te dedicás/);
      assert.ok(!/ARCA|categoría|Elena|CONTRIBUYENTE DEMO/i.test(r.text), r.text);
      await tap(W, "Cancelar");
    } finally {
      setPadronConsultantForTests(undefined);
    }
  });
  await check("A4. alta: sin monotributo en ARCA se avisa y se puede seguir; con ARCA caído se puede reintentar o seguir", async () => {
    setPadronConsultantForTests(simulatedPadron);
    try {
      const W = "+5491155550203";
      await say(W, "hola, quiero darme de alta");
      await tap(W, "Empezar");
      await say(W, "Empresa Prueba");
      await say(W, "empresa.arca@ejemplo.com");
      const general = await say(W, validCuit("3055443322"));
      assert.match(general.text, /Sin inscripción en monotributo: ARCA no informa inscripción en el monotributo\. Figura inscripto en el régimen general[\s\S]*\[Seguir igual\]/);
      await tap(W, "Escribir otro CUIT");
      const down = await say(W, validCuit("2099112233")); // "99": el simulador no responde
      assert.match(down.text, /Verificación pendiente: no pudimos consultar ARCA[\s\S]*Todavía no hay un dato verificado[\s\S]*\[Reintentar\]/);
      assert.match((await tap(W, "Seguir")).text, /A qué te dedicás/);
      await tap(W, "Cancelar");
    } finally {
      setPadronConsultantForTests(undefined);
    }
  });
  await check("A5. alta: tope de consultas a ARCA por número (los resultados reutilizados no cuentan); pasado el tope el alta sigue sin verificar", async () => {
    let calls = 0;
    setPadronConsultantForTests({ source: simulatedPadron.source, consult: async (c: string) => { calls += 1; return simulatedPadron.consult(c); } });
    try {
      const W = "+5491155550204";
      const cuits = ["2735000011", "2735000022", "2735000033", "2735000044", "2735000055", "2735000066"].map(validCuit);
      for (const c of cuits.slice(0, SIGNUP_LIMIT.cuits)) {
        const r = await consultPadron({ studyId: admin.studyId, cuit: c, channel: "WHATSAPP", requestedFrom: W });
        assert.ok(r.ok && !r.reused);
      }
      // Un CUIT ya consultado se puede volver a pedir (reintento), pero uno nuevo no: no se llama a ARCA ni se guarda nada.
      await prisma.padronCheck.updateMany({ where: { requestedFrom: W }, data: { checkedAt: new Date(Date.now() - 2 * 60_000) } });
      assert.ok((await consultPadron({ studyId: admin.studyId, cuit: cuits[0], channel: "WHATSAPP", requestedFrom: W, force: true })).ok);
      const before = calls;
      const blocked = await consultPadron({ studyId: admin.studyId, cuit: cuits[5], channel: "WHATSAPP", requestedFrom: W });
      assert.ok(!blocked.ok && blocked.reason === "LIMITE");
      assert.equal(calls, before);
      assert.equal(await prisma.padronCheck.count({ where: { cuit: cuits[5] } }), 0);
      // Otro número no está afectado.
      assert.ok((await consultPadron({ studyId: admin.studyId, cuit: cuits[5], channel: "WHATSAPP", requestedFrom: "+5491155550299" })).ok);
      // Por el bot: avisa y sigue con el alta.
      await say(W, "hola, quiero darme de alta");
      await tap(W, "Empezar");
      await say(W, "Muchas Consultas");
      await say(W, "muchas.consultas@ejemplo.com");
      const r = await say(W, validCuit("2735000077"));
      assert.match(r.text, /varias consultas a ARCA desde este número[\s\S]*A qué te dedicás/);
      await tap(W, "Cancelar");
      // Pasadas 24 horas vuelve a poder consultar.
      await prisma.padronCheck.updateMany({ where: { requestedFrom: W }, data: { checkedAt: new Date(Date.now() - 25 * 3_600_000) } });
      assert.ok((await consultPadron({ studyId: admin.studyId, cuit: validCuit("2735000077"), channel: "WHATSAPP", requestedFrom: W })).ok);
    } finally {
      setPadronConsultantForTests(undefined);
    }
  });
  await check("R6. bandeja del estudio: búsqueda por número, CUIT, contribuyente y asunto, y páginas de 50", async () => {
    const sample = (await listInbox(admin, { status: "todas", q: "", page: 1 })).rows.find((r) => r.taxpayer);
    assert.ok(sample);
    const byCode = await listInbox(admin, { status: "todas", q: requestCode(sample.id).toLowerCase() });
    assert.ok(byCode.rows.some((r) => r.id === sample.id) && byCode.total <= 3);
    const tp = await prisma.taxpayer.findUniqueOrThrow({ where: { id: sample.taxpayer!.id } });
    const cuitDashed = `${tp.cuit.slice(0, 2)}-${tp.cuit.slice(2, 10)}-${tp.cuit.slice(10)}`;
    assert.ok((await listInbox(admin, { status: "todas", q: cuitDashed })).rows.every((r) => r.taxpayer?.id === tp.id));
    assert.ok((await listInbox(admin, { status: "todas", q: tp.name })).rows.some((r) => r.id === sample.id));
    // Una palabra que empieza con "s" no se toma como número de solicitud.
    assert.ok(Array.isArray((await listInbox(admin, { status: "todas", q: "sueldo" })).rows));
    const stamp = `Paginado ${Date.now()}`;
    await prisma.serviceRequest.createMany({
      data: Array.from({ length: INBOX_PAGE_SIZE + 5 }, (_, i) => ({
        studyId: admin.studyId,
        createdById: admin.id,
        topic: "OTRO",
        subject: `${stamp} ${i}`,
        status: "ABIERTA",
        channel: "WEB",
        priority: "NORMAL",
      })),
    });
    try {
      const p1 = await listInbox(admin, { q: stamp });
      assert.equal(p1.total, INBOX_PAGE_SIZE + 5);
      assert.equal(p1.pages, 2);
      assert.equal(p1.rows.length, INBOX_PAGE_SIZE);
      const p2 = await listInbox(admin, { q: stamp, page: 2 });
      assert.equal(p2.rows.length, 5);
      assert.ok(!p2.rows.some((r) => p1.rows.some((x) => x.id === r.id)));
      assert.equal((await listInbox(admin, { q: stamp, page: 99 })).page, 2); // una página que no existe muestra la última
    } finally {
      await prisma.serviceRequest.deleteMany({ where: { subject: { startsWith: stamp } } });
    }
  });
  await check("D5. archivo subido por error: se reemplaza o se borra con motivo; los adjuntos de solicitudes no", async () => {
    const pdf = (text: string): UploadFile => ({ name: `${text}.pdf`, type: "application/pdf", bytes: new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`) });
    const up = await uploadTaxpayerDocuments(admin, ana.id, [pdf("equivocado")], { category: "CONSTANCIA", visibility: "CLIENTE", note: "" });
    assert.ok(up.ok, up.message);
    const doc = await prisma.document.findFirstOrThrow({ where: { taxpayerId: ana.id, fileName: "equivocado.pdf" }, orderBy: { createdAt: "desc" } });
    // Sin motivo o sin archivo válido no cambia nada.
    const bad = await replaceDocumentFile(admin, doc.id, { name: "x.pdf", type: "application/pdf", bytes: new TextEncoder().encode("<html>") }, "");
    assert.ok(!bad.ok && bad.fieldErrors?.reason && bad.fieldErrors?.file);
    await assert.rejects(() => replaceDocumentFile(clienteA, doc.id, pdf("correcto"), "Me equivoqué de archivo"));
    const rep = await replaceDocumentFile(admin, doc.id, pdf("correcto"), "Me equivoqué de archivo");
    assert.ok(rep.ok, rep.message);
    const after = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    assert.equal(after.fileName, "correcto.pdf");
    assert.equal(after.visibility, "CLIENTE");
    assert.equal(await storage.get(doc.storageKey), null); // el archivo anterior se borró
    assert.match((await readDocumentBytes(after))!.toString(), /correcto/);
    assert.ok(await getAuthorizedDocument(clienteA, doc.id)); // el cliente ve el nuevo
    // Borrar: pide confirmación y motivo; después nadie lo puede descargar.
    assert.ok(!(await deleteDocument(admin, doc.id, "Ya no corresponde", false)).ok);
    assert.ok((await deleteDocument(admin, doc.id, "Ya no corresponde", true)).ok);
    assert.equal(await getAuthorizedDocument(admin, doc.id), null);
    assert.equal(await storage.get(after.storageKey), null);
    const audit = await prisma.auditEvent.findMany({ where: { entityId: doc.id, action: { in: ["DOCUMENT_REPLACE", "DOCUMENT_DELETE"] } } });
    assert.equal(audit.length, 2);
    assert.ok(audit.every((a) => /Motivo:/.test(a.detail ?? "")));
    // Un adjunto de una solicitud no se puede borrar ni reemplazar.
    const attachment = await prisma.document.findFirst({ where: { studyId: admin.studyId, messageId: { not: null } } });
    if (attachment) {
      assert.ok(!(await deleteDocument(admin, attachment.id, "Prueba de adjunto", true)).ok);
      assert.ok(!(await replaceDocumentFile(admin, attachment.id, pdf("otro"), "Prueba de adjunto")).ok);
    }
  });
  await check("R5. el mismo evento de WhatsApp dos veces a la vez: una sola solicitud y las dos respuestas dan el mismo número", async () => {
    const ref = `WA:prueba-simultanea-${Date.now()}`;
    const input = { taxpayerId: ana.id, topic: "DOCUMENTACION" as const, subject: "Pido: prueba simultánea", body: "Hola", channel: "WHATSAPP", externalRef: ref };
    const [a, b] = await Promise.all([createRequest(clienteA, input, [], origin), createRequest(clienteA, input, [], origin)]);
    assert.ok(a.ok && b.ok, `${a.message} / ${b.message}`);
    assert.equal(a.requestId, b.requestId);
    assert.equal(await prisma.serviceRequest.count({ where: { subject: "Pido: prueba simultánea" } }), 1);
  });

  console.log("Clave fiscal guardada (cifrada)");
  await check("V1. cifrado: ida y vuelta, IV distinto cada vez, y no se abre con otra llave, otro contribuyente ni datos alterados", () => {
    const k = randomBytes(32);
    const a = encryptSecret("MiClave#2026", "est1", "tp1", k);
    const b = encryptSecret("MiClave#2026", "est1", "tp1", k);
    assert.notEqual(a.ciphertext + a.iv, b.ciphertext + b.iv);
    assert.equal(decryptSecret(a, "est1", "tp1", k), "MiClave#2026");
    assert.throws(() => decryptSecret(a, "est1", "tp1", randomBytes(32)));
    assert.throws(() => decryptSecret(a, "est1", "tp2", k));
    const tampered = Buffer.from(a.ciphertext, "base64");
    tampered[0] ^= 1;
    assert.throws(() => decryptSecret({ ...a, ciphertext: tampered.toString("base64") }, "est1", "tp1", k));
  });
  await check("V2. sin FISCAL_VAULT_KEY no se guarda nada", async () => {
    setVaultKeyForTests(null);
    try {
      const r = await saveFiscalKey(clienteA, ana.id, "Clave123", true);
      assert.equal(r.ok, false);
      assert.equal(await prisma.fiscalCredential.count(), 0);
    } finally {
      setVaultKeyForTests(undefined);
    }
  });
  await check("V3. guardar, ver con contraseña, avisar y borrar: permisos, auditoría y la clave nunca en la base ni en correos", async () => {
    setVaultKeyForTests(randomBytes(32));
    const SECRET = "ClaveFiscal-Prueba-9876";
    try {
      // Sin consentimiento o sin acceso, no se guarda.
      assert.equal((await saveFiscalKey(clienteA, ana.id, SECRET, false)).ok, false);
      assert.equal((await saveFiscalKey(clienteB, ana.id, SECRET, true)).ok, false);
      assert.equal((await saveFiscalKey(otherAdmin, ana.id, SECRET, true)).ok, false);
      const saved = await saveFiscalKey(clienteA, ana.id, SECRET, true);
      assert.ok(saved.ok, saved.message);
      const row = await prisma.fiscalCredential.findUniqueOrThrow({ where: { taxpayerId: ana.id } });
      assert.ok(!row.ciphertext.includes(SECRET) && !Buffer.from(row.ciphertext, "base64").toString("utf8").includes(SECRET));
      assert.equal((await getVaultStatus(clienteA, ana.id))?.saved, true);
      assert.equal(await getVaultStatus(clienteB, ana.id), null);
      // Solo el admin del estudio, con su contraseña.
      assert.equal((await revealFiscalKey(clienteA, ana.id, "Demo1234!")).ok, false);
      assert.equal((await revealFiscalKey(otherAdmin, ana.id, "Demo1234!")).ok, false);
      assert.equal((await revealFiscalKey(admin, ana.id, "otra-cosa")).ok, false);
      assert.equal(await prisma.auditEvent.count({ where: { action: "FISCAL_KEY_VIEWED", entityId: ana.id } }), 0);
      const mailsBefore = await prisma.outboxEmail.count({ where: { to: clienteA.email } });
      const seen = await revealFiscalKey(admin, ana.id, "Demo1234!");
      assert.ok(seen.ok && seen.secret === SECRET, seen.message);
      assert.equal(await prisma.auditEvent.count({ where: { action: "FISCAL_KEY_VIEWED", entityId: ana.id, actorId: admin.id } }), 1);
      assert.equal(await prisma.outboxEmail.count({ where: { to: clienteA.email } }), mailsBefore + 1);
      assert.equal((await getVaultStatus(clienteA, ana.id))?.views.length, 1);
      // La clave no aparece en correos ni en la auditoría.
      assert.ok(!(await prisma.outboxEmail.findFirst({ where: { body: { contains: SECRET } } })));
      assert.ok(!(await prisma.auditEvent.findFirst({ where: { detail: { contains: SECRET } } })));
      // Reemplazar y borrar.
      assert.ok((await saveFiscalKey(clienteA, ana.id, "OtraClave-1", true)).ok);
      assert.equal(await prisma.auditEvent.count({ where: { action: "FISCAL_KEY_REPLACED", entityId: ana.id } }), 1);
      assert.equal((await deleteFiscalKey(clienteB, ana.id)).ok, false);
      assert.ok((await deleteFiscalKey(clienteA, ana.id)).ok);
      assert.equal(await prisma.fiscalCredential.count({ where: { taxpayerId: ana.id } }), 0);
      assert.equal((await revealFiscalKey(admin, ana.id, "Demo1234!")).ok, false);
    } finally {
      setVaultKeyForTests(undefined);
      await prisma.fiscalCredential.deleteMany();
    }
  });

  console.log("Avisos de facturación según el modo real del CUIT");
  await check("F-MODO. el aviso sigue la misma decisión que la emisión: simulada, homologación o producción", async () => {
    const { billingModeFor, BILLING_MODE_NOTICE } = await import("@/modules/billing/mode");
    const fake = (env: "PRODUCCION" | "HOMOLOGACION") => ({ client: { env } as unknown as WsfeClient, pointOfSale: 1, cuits: ["23447883449"], concept: 2 as const });
    try {
      setWsfeForTests(null);
      assert.equal(billingModeFor("23447883449").mode, "SIMULADO");
      setWsfeForTests(fake("PRODUCCION"));
      assert.deepEqual(billingModeFor("23447883449"), { mode: "PRODUCCION", pointOfSale: 1 });
      assert.equal(billingModeFor("20123456786").mode, "SIMULADO"); // otro CUIT sigue simulado
      assert.match(BILLING_MODE_NOTICE.PRODUCCION.confirm, /CAE/);
      assert.doesNotMatch(BILLING_MODE_NOTICE.PRODUCCION.text, /simulad/);
      setWsfeForTests(fake("HOMOLOGACION"));
      assert.equal(billingModeFor("23447883449").mode, "HOMOLOGACION");
    } finally {
      setWsfeForTests(undefined);
    }
  });

  console.log(`\n${passed} verificaciones OK`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
