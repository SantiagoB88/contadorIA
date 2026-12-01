import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  APP_MODE,
  DEMO_POINT_OF_SALE,
  INVOICE_SOURCE,
  INVOICE_STATUS,
  MONOTRIBUTO_INVOICE_TYPE,
  STATUS_LABEL,
} from "@/lib/constants";
import { cuitProblem, isValidCuit, normalizeCuit } from "@/lib/cuit";
import { addDaysYmd, formatDateAR, isValidYmd, todayAR } from "@/lib/dates";
import { formatARS, lineSubtotalCents, parseAmountToCents, parseQuantityMilli } from "@/lib/money";
import type { CurrentUser } from "@/lib/auth";
import { getAuthorizedTaxpayer } from "@/modules/taxpayers/access";
import { getInvoiceProvider, type IssueResult } from "@/providers/invoice";
import { wsfeFor } from "@/providers/arca/wsfe-setup";
import { arcaAuthorizedMessage, emitWithArca, PENDING_MESSAGE, verifyPendingInvoice, type AssociatedInvoice } from "./arca-emit";
import { withArcaLock } from "./arca-lock";
import { consumerIdProblem } from "./consumer-threshold";
import { CREDIT_NOTE_TYPE, invoiceTypePrefix, isCreditNote } from "./kinds";

// Facturador propio. Todo el cálculo y las reglas viven acá; las pantallas solo muestran.
// Sin dependencias de Next, para poder probarlo con `npm run verify`.

export const MAX_ITEMS = 20;
export const MAX_DAYS_BACK = 10; // la fecha del comprobante puede ser hasta 10 días anterior a hoy
const MAX_TOTAL_CENTS = 100_000_000_000n; // $ 1.000 millones
const DOC_TYPES = ["CUIT", "DNI", "SIN_IDENTIFICAR"];
const TAX_CONDITIONS = ["CONSUMIDOR_FINAL", "RESPONSABLE_INSCRIPTO", "MONOTRIBUTO", "EXENTO"];

export type DraftItemInput = { description: string; quantity: string; unitPrice: string };

export type DraftInput = {
  issueDate: string;
  recipientMode: "existente" | "nuevo";
  recipientId: string;
  recipientName: string;
  docType: string;
  docNumber: string;
  taxCondition: string;
  saveRecipient: boolean;
  recipientAlias?: string; // cómo guardarlo (opcional); la razón social sigue siendo recipientName
  items: DraftItemInput[];
};

export type BillingResult =
  | { ok: true; message: string; invoiceId?: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string>; invoiceId?: string };

export function formatInvoiceNumber(type: string | null, pointOfSale: number | null, number: number | null): string {
  if (!type || pointOfSale === null || number === null) return "Sin número";
  return `${invoiceTypePrefix(type)} ${String(pointOfSale).padStart(5, "0")}-${String(number).padStart(8, "0")}`;
}

/** Factura del estudio del usuario y de un contribuyente al que tiene acceso hoy. Si no, null. */
export async function getAuthorizedInvoice(user: CurrentUser, invoiceId: string) {
  if (!invoiceId) return null;
  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, studyId: user.studyId, environment: APP_MODE },
    include: { items: { orderBy: { position: "asc" } }, taxpayer: true },
  });
  if (!invoice) return null;
  const taxpayer = await getAuthorizedTaxpayer(user, invoice.taxpayerId);
  return taxpayer ? invoice : null;
}

/** Mensaje cuando falta el inicio de actividad al emitir (bot y web lo explican igual). */
export const START_DATE_MISSING_TO_EMIT =
  "Para emitir falta la fecha de inicio de actividad, que va impresa en la factura. Cargala y volvé a confirmar: el borrador queda guardado.";

function dateProblem(issueDate: string, taxpayerStart: string | null): string | null {
  const today = todayAR();
  if (!isValidYmd(issueDate)) return "Ingresá una fecha válida.";
  if (issueDate > today) return "La fecha no puede ser futura.";
  if (issueDate < addDaysYmd(today, -MAX_DAYS_BACK)) return `La fecha puede ser hasta ${MAX_DAYS_BACK} días anterior a hoy.`;
  if (taxpayerStart && issueDate < taxpayerStart) return `La fecha es anterior al inicio de actividad (${formatDateAR(taxpayerStart)}).`;
  return null;
}

type ValidDraft = {
  issueDate: string;
  recipient: { id: string | null; name: string; docType: string; docNumber: string | null; taxCondition: string };
  saveRecipient: boolean;
  alias: string | null;
  items: { description: string; quantityMilli: number; unitPriceCents: bigint; subtotalCents: bigint }[];
  totalCents: bigint;
};

async function validateDraft(
  taxpayer: { id: string; studyId: string; startDate: string | null },
  input: DraftInput,
): Promise<{ ok: true; data: ValidDraft } | { ok: false; fieldErrors: Record<string, string> }> {
  const e: Record<string, string> = {};

  const dp = dateProblem(input.issueDate, taxpayer.startDate);
  if (dp) e.issueDate = dp;

  // Receptor
  let recipient: ValidDraft["recipient"] | null = null;
  if (input.recipientMode === "existente") {
    const saved = input.recipientId
      ? await prisma.invoiceRecipient.findFirst({
          where: { id: input.recipientId, taxpayerId: taxpayer.id, studyId: taxpayer.studyId },
        })
      : null;
    if (!saved) e.recipientId = "Elegí un receptor de la lista.";
    else {
      recipient = {
        id: saved.id,
        name: saved.name,
        docType: saved.docType,
        docNumber: saved.docNumber,
        taxCondition: saved.taxCondition,
      };
    }
  } else {
    const name = input.recipientName.trim();
    const docType = input.docType;
    const taxCondition = input.taxCondition;
    let docNumber: string | null = input.docNumber.replace(/\D/g, "") || null;

    if (name.length < 2 || name.length > 120) e.recipientName = "Ingresá el nombre o razón social (2 a 120 caracteres).";
    if (!TAX_CONDITIONS.includes(taxCondition)) e.taxCondition = "Elegí la condición frente al IVA.";
    if (!DOC_TYPES.includes(docType)) e.docType = "Elegí el tipo de documento.";
    else if (docType === "CUIT") {
      docNumber = normalizeCuit(input.docNumber);
      if (!isValidCuit(docNumber)) e.docNumber = `El CUIT no es válido: ${cuitProblem(docNumber)}`;
    } else if (docType === "DNI") {
      if (!docNumber || !/^\d{7,8}$/.test(docNumber)) e.docNumber = "El DNI tiene que tener 7 u 8 números.";
    } else {
      docNumber = null;
      if (taxCondition !== "CONSUMIDOR_FINAL") e.docType = "Sin identificar solo se permite para consumidor final.";
    }
    if (taxCondition !== "CONSUMIDOR_FINAL" && TAX_CONDITIONS.includes(taxCondition) && docType !== "CUIT") {
      e.docType = "Para esa condición frente al IVA el receptor tiene que tener CUIT.";
    }
    recipient = { id: null, name, docType, docNumber, taxCondition };
  }
  const alias = input.recipientAlias?.trim().replace(/\s+/g, " ") || null;
  if (alias && (alias.length < 2 || alias.length > 60)) e.recipientAlias = "El nombre para guardarlo tiene que tener entre 2 y 60 caracteres.";

  // Conceptos (se ignoran las filas totalmente vacías)
  // El índice es el de la fila en el formulario, para que el error aparezca al lado del campo correcto.
  const rows = input.items
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.description.trim() || row.quantity.trim() || row.unitPrice.trim());
  const items: ValidDraft["items"] = [];
  if (rows.length === 0) e.items = "Agregá al menos un concepto.";
  if (rows.length > MAX_ITEMS) e.items = `Máximo ${MAX_ITEMS} conceptos por factura.`;
  rows.slice(0, MAX_ITEMS).forEach(({ row, index: i }) => {
    const description = row.description.trim();
    const quantityMilli = parseQuantityMilli(row.quantity);
    const unitPriceCents = parseAmountToCents(row.unitPrice);
    if (description.length < 2 || description.length > 200) e[`item-${i}-description`] = "Describí el concepto (2 a 200 caracteres).";
    if (quantityMilli === null || quantityMilli <= 0) e[`item-${i}-quantity`] = "Cantidad inválida.";
    if (unitPriceCents === null || unitPriceCents <= 0n) e[`item-${i}-price`] = "Precio inválido.";
    if (quantityMilli && unitPriceCents && quantityMilli > 0 && unitPriceCents > 0n) {
      items.push({ description, quantityMilli, unitPriceCents, subtotalCents: lineSubtotalCents(quantityMilli, unitPriceCents) });
    }
  });
  const totalCents = items.reduce((acc, it) => acc + it.subtotalCents, 0n);
  if (!e.items && Object.keys(e).every((k) => !k.startsWith("item-")) && totalCents <= 0n) e.items = "El total tiene que ser mayor a cero.";
  if (totalCents > MAX_TOTAL_CENTS) e.items = "El total es demasiado alto para un comprobante.";
  const idProblem = recipient ? consumerIdProblem(recipient.docType, totalCents) : null;
  if (idProblem) e[input.recipientMode === "existente" ? "recipientId" : "docType"] = idProblem;

  if (Object.keys(e).length > 0 || !recipient) return { ok: false, fieldErrors: e };
  return { ok: true, data: { issueDate: input.issueDate, recipient, saveRecipient: input.saveRecipient, alias, items, totalCents } };
}

function summary(items: { description: string }[]): string {
  const first = items[0]?.description ?? "";
  const text = items.length > 1 ? `${first} y ${items.length - 1} más` : first;
  return text.slice(0, 200);
}

/** Crea o actualiza un borrador. El total lo calcula el servidor: nunca se acepta un total del navegador. */
export async function saveDraft(
  user: CurrentUser,
  taxpayerId: string,
  input: DraftInput,
  invoiceId?: string,
): Promise<BillingResult> {
  const taxpayer = await getAuthorizedTaxpayer(user, taxpayerId);
  if (!taxpayer) return { ok: false, message: "No tenés acceso a este contribuyente." };

  if (invoiceId) {
    const existing = await getAuthorizedInvoice(user, invoiceId);
    if (!existing || existing.taxpayerId !== taxpayer.id || existing.source !== INVOICE_SOURCE.FACTURADOR) {
      return { ok: false, message: "No encontramos el borrador." };
    }
    if (existing.status !== INVOICE_STATUS.BORRADOR) return { ok: false, message: "Solo se pueden editar borradores." };
    if (isCreditNote(existing)) return { ok: false, message: "La nota de crédito copia la factura que anula: no se edita." };
  }

  const v = await validateDraft(taxpayer, input);
  if (!v.ok) return { ok: false, message: "Revisá los campos marcados.", fieldErrors: v.fieldErrors };
  const d = v.data;

  const id = await prisma.$transaction(async (tx) => {
    let recipientId = d.recipient.id;
    if (!recipientId && d.saveRecipient) {
      // Mismo documento ya guardado para este contribuyente: se reutiliza, no se duplica.
      const existing = d.recipient.docNumber
        ? await tx.invoiceRecipient.findFirst({
            where: { taxpayerId: taxpayer.id, docType: d.recipient.docType, docNumber: d.recipient.docNumber },
          })
        : null;
      const saved =
        existing ??
        (await tx.invoiceRecipient.create({
          data: {
            studyId: taxpayer.studyId,
            taxpayerId: taxpayer.id,
            name: d.recipient.name,
            alias: d.alias,
            docType: d.recipient.docType,
            docNumber: d.recipient.docNumber,
            taxCondition: d.recipient.taxCondition,
          },
        }));
      recipientId = saved.id;
    }

    const fields = {
      issueDate: d.issueDate,
      recipientId,
      recipientName: d.recipient.name,
      recipientDocType: d.recipient.docType,
      recipientDocNumber: d.recipient.docNumber,
      recipientTaxCondition: d.recipient.taxCondition,
      description: summary(d.items),
      amountCents: d.totalCents,
    };
    const items = d.items.map((it, position) => ({ ...it, position }));

    if (invoiceId) {
      // Condicionado al estado: si se emitió mientras tanto, no se pisa.
      const { count } = await tx.invoice.updateMany({
        where: { id: invoiceId, status: INVOICE_STATUS.BORRADOR },
        data: fields,
      });
      if (count !== 1) throw new Error("El borrador ya no se puede editar.");
      await tx.invoiceItem.deleteMany({ where: { invoiceId } });
      await tx.invoiceItem.createMany({ data: items.map((it) => ({ ...it, invoiceId })) });
      return invoiceId;
    }

    const created = await tx.invoice.create({
      data: {
        ...fields,
        studyId: taxpayer.studyId,
        taxpayerId: taxpayer.id,
        status: INVOICE_STATUS.BORRADOR,
        source: INVOICE_SOURCE.FACTURADOR,
        environment: APP_MODE,
        invoiceType: MONOTRIBUTO_INVOICE_TYPE,
        pointOfSale: DEMO_POINT_OF_SALE,
        createdById: user.id,
        items: { create: items },
      },
    });
    return created.id;
  });

  await prisma.auditEvent.create({
    data: {
      studyId: user.studyId,
      actorId: user.id,
      action: invoiceId ? "INVOICE_DRAFT_UPDATE" : "INVOICE_DRAFT_CREATE",
      entity: "Invoice",
      entityId: id,
      detail: `${taxpayer.name}: ${formatARS(d.totalCents)}`,
    },
  });
  return { ok: true, message: "Borrador guardado.", invoiceId: id };
}

export async function deleteDraft(user: CurrentUser, invoiceId: string): Promise<BillingResult> {
  const invoice = await getAuthorizedInvoice(user, invoiceId);
  if (!invoice || invoice.source !== INVOICE_SOURCE.FACTURADOR) return { ok: false, message: "No encontramos el borrador." };
  // Solo se borran borradores: un comprobante emitido nunca se elimina.
  const { count } = await prisma.invoice.deleteMany({ where: { id: invoice.id, status: INVOICE_STATUS.BORRADOR } });
  if (count !== 1) return { ok: false, message: "Solo se pueden eliminar borradores." };
  await prisma.auditEvent.create({
    data: { studyId: user.studyId, actorId: user.id, action: "INVOICE_DRAFT_DELETE", entity: "Invoice", entityId: invoice.id },
  });
  return { ok: true, message: "Borrador eliminado." };
}

/** Crea un borrador nuevo con los mismos datos (útil después de un rechazo). */
export async function duplicateAsDraft(user: CurrentUser, invoiceId: string): Promise<BillingResult> {
  const source = await getAuthorizedInvoice(user, invoiceId);
  if (!source || source.source !== INVOICE_SOURCE.FACTURADOR) return { ok: false, message: "No encontramos la factura." };
  if (isCreditNote(source)) return { ok: false, message: "Una nota de crédito no se copia. Para facturar de nuevo, creá una factura nueva." };
  const today = todayAR();
  const created = await prisma.invoice.create({
    data: {
      studyId: source.studyId,
      taxpayerId: source.taxpayerId,
      issueDate: source.taxpayer.startDate && today < source.taxpayer.startDate ? source.taxpayer.startDate : today,
      recipientId: source.recipientId,
      recipientName: source.recipientName,
      recipientDocType: source.recipientDocType,
      recipientDocNumber: source.recipientDocNumber,
      recipientTaxCondition: source.recipientTaxCondition,
      description: source.description,
      amountCents: source.amountCents,
      status: INVOICE_STATUS.BORRADOR,
      source: INVOICE_SOURCE.FACTURADOR,
      environment: source.environment,
      invoiceType: source.invoiceType,
      pointOfSale: source.pointOfSale,
      createdById: user.id,
      items: {
        create: source.items.map((it) => ({
          position: it.position,
          description: it.description,
          quantityMilli: it.quantityMilli,
          unitPriceCents: it.unitPriceCents,
          subtotalCents: it.subtotalCents,
        })),
      },
    },
  });
  await prisma.auditEvent.create({
    data: {
      studyId: user.studyId,
      actorId: user.id,
      action: "INVOICE_DRAFT_DUPLICATE",
      entity: "Invoice",
      entityId: created.id,
      detail: `Copia de ${source.id}`,
    },
  });
  return { ok: true, message: "Se creó un borrador nuevo.", invoiceId: created.id };
}

function requestHash(invoiceId: string, simulateRejection: boolean): string {
  return createHash("sha256").update(JSON.stringify({ invoiceId, simulateRejection })).digest("hex");
}

const STALE_MS = 2 * 60 * 1000;

/**
 * Si un intento quedó EN_PROCESO (por ejemplo, se cortó el servidor), se reconcilia con el estado del comprobante
 * antes de permitir otro. Con el proveedor simulado no hubo envío externo, así que se puede volver a borrador.
 */
async function reconcileStale(invoiceId: string) {
  const stale = await prisma.invoiceAttempt.findMany({
    where: { invoiceId, status: "EN_PROCESO", updatedAt: { lt: new Date(Date.now() - STALE_MS) } },
    include: { invoice: true },
  });
  for (const attempt of stale) {
    // Con ARCA: si ya se pidió el CAE, pudo haber quedado autorizada → "Pendiente de verificación" (nunca borrador).
    if (attempt.invoice.arcaRequestedAt && attempt.invoice.status === INVOICE_STATUS.EN_PROCESO) {
      await prisma.$transaction([
        prisma.invoiceAttempt.update({ where: { id: attempt.id }, data: { status: "COMPLETADO", resultStatus: INVOICE_STATUS.PENDIENTE_VERIFICACION } }),
        prisma.invoice.updateMany({ where: { id: invoiceId, status: INVOICE_STATUS.EN_PROCESO }, data: { status: INVOICE_STATUS.PENDIENTE_VERIFICACION } }),
      ]);
      continue;
    }
    const finished = ([INVOICE_STATUS.SIMULADO, INVOICE_STATUS.RECHAZADO, INVOICE_STATUS.AUTORIZADO, INVOICE_STATUS.PENDIENTE_VERIFICACION] as string[]).includes(
      attempt.invoice.status,
    );
    await prisma.$transaction([
      prisma.invoiceAttempt.update({
        where: { id: attempt.id },
        data: finished
          ? { status: "COMPLETADO", resultStatus: attempt.invoice.status }
          : { status: "FALLIDO", error: "Interrumpido antes de terminar; se volvió a borrador." },
      }),
      ...(finished
        ? []
        : [
            prisma.invoice.updateMany({
              where: { id: invoiceId, status: INVOICE_STATUS.EN_PROCESO },
              data: { status: INVOICE_STATUS.BORRADOR },
            }),
          ]),
    ]);
  }
}

function resultMessage(
  status: string | null,
  invoice: { invoiceType: string | null; pointOfSale: number | null; number: number | null; rejectionReason?: string | null; cae?: string | null; caeDueDate?: string | null; arcaEnv?: string | null },
) {
  if (status === INVOICE_STATUS.AUTORIZADO) {
    return arcaAuthorizedMessage({ pointOfSale: invoice.pointOfSale, number: invoice.number, cae: invoice.cae ?? null, caeDueDate: invoice.caeDueDate ?? null, arcaEnv: invoice.arcaEnv ?? null, invoiceType: invoice.invoiceType });
  }
  if (status === INVOICE_STATUS.PENDIENTE_VERIFICACION) return PENDING_MESSAGE;
  if (status === INVOICE_STATUS.SIMULADO) {
    return `${isCreditNote(invoice) ? "Nota de crédito" : "Factura"} emitida en simulación: ${formatInvoiceNumber(invoice.invoiceType, invoice.pointOfSale, invoice.number)}.`;
  }
  if (status === INVOICE_STATUS.RECHAZADO) return `La emisión fue rechazada: ${invoice.rejectionReason ?? "sin detalle"}`;
  return `Estado: ${STATUS_LABEL[status ?? ""] ?? status}.`;
}

/**
 * Emite un borrador con el proveedor del modo actual (en DEMO, el simulador).
 * Idempotente: la misma clave con el mismo pedido devuelve el mismo resultado; con otro pedido, conflicto.
 */
export async function emitInvoice(
  user: CurrentUser,
  invoiceId: string,
  idempotencyKey: string,
  simulateRejection: boolean,
): Promise<BillingResult> {
  if (!/^[\w-]{8,100}$/.test(idempotencyKey)) return { ok: false, message: "Pedido inválido. Recargá la página." };
  let invoice = await getAuthorizedInvoice(user, invoiceId);
  if (!invoice || invoice.source !== INVOICE_SOURCE.FACTURADOR) return { ok: false, message: "No encontramos la factura." };
  if (simulateRejection && APP_MODE !== "DEMO") return { ok: false, message: "El rechazo simulado solo existe en modo DEMO." };
  // Nota de crédito: va por el mismo camino que la factura que anula (ARCA si tiene CAE; si no, simulación).
  const credit = isCreditNote(invoice) ? await creditNoteRoute(invoice) : null;
  if (credit && !credit.ok) return { ok: false, message: credit.message, invoiceId: invoice.id };
  const arca = credit ? credit.arca : wsfeFor(invoice.taxpayer.cuit);
  if (simulateRejection && arca) return { ok: false, message: "El rechazo simulado no existe cuando el emisor factura con ARCA." };

  await reconcileStale(invoice.id);

  const hash = requestHash(invoice.id, simulateRejection);
  const uniqueKey = {
    studyId_taxpayerId_environment_idempotencyKey: {
      studyId: invoice.studyId,
      taxpayerId: invoice.taxpayerId,
      environment: invoice.environment,
      idempotencyKey,
    },
  };

  const previous = async (): Promise<BillingResult | null> => {
    const attempt = await prisma.invoiceAttempt.findUnique({ where: uniqueKey, include: { invoice: true } });
    if (!attempt) return null;
    if (attempt.requestHash !== hash || attempt.invoiceId !== invoiceId) {
      return { ok: false, message: "Esta clave de emisión ya se usó para otro pedido. Recargá la página." };
    }
    if (attempt.status === "COMPLETADO") {
      return { ok: attempt.resultStatus === INVOICE_STATUS.SIMULADO || attempt.resultStatus === INVOICE_STATUS.AUTORIZADO, message: resultMessage(attempt.resultStatus, attempt.invoice), invoiceId };
    }
    if (attempt.status === "EN_PROCESO") {
      return { ok: false, message: "La emisión ya está en proceso. Actualizá la página en unos segundos." };
    }
    return { ok: false, message: attempt.error ?? "La emisión anterior falló. Recargá la página para reintentar." };
  };

  const repeated = await previous();
  if (repeated) return repeated;

  // Pedida a ARCA sin respuesta: antes de volver a emitir se consulta si quedó autorizada.
  if (invoice.status === INVOICE_STATUS.PENDIENTE_VERIFICACION) {
    const verified = await verifyPendingInvoice(invoice, user.id);
    if (verified.status !== INVOICE_STATUS.BORRADOR) return { ok: verified.ok, message: verified.message, invoiceId: invoice.id };
    invoice = (await getAuthorizedInvoice(user, invoiceId))!;
  }

  if (invoice.status !== INVOICE_STATUS.BORRADOR) {
    return { ok: false, message: `${isCreditNote(invoice) ? "La nota de crédito" : "La factura"} no está en borrador. ${resultMessage(invoice.status, invoice)}` };
  }
  // La fecha de inicio de actividad va impresa en la factura: es la etapa en la que hace falta (no se pide en el alta).
  if (!invoice.taxpayer.startDate) {
    return { ok: false, message: START_DATE_MISSING_TO_EMIT };
  }
  const dp = dateProblem(invoice.issueDate, invoice.taxpayer.startDate);
  if (dp) return { ok: false, message: `No se puede emitir: ${dp} Editá el borrador.` };
  if (invoice.items.length === 0 || invoice.amountCents <= 0n) {
    return { ok: false, message: "No se puede emitir: el borrador no tiene conceptos válidos." };
  }
  // Borradores guardados antes de la regla: se controla también al emitir.
  const idProblem = consumerIdProblem(invoice.recipientDocType, invoice.amountCents);
  if (idProblem) return { ok: false, message: `No se puede emitir: ${idProblem} Editá el borrador.` };

  // 1. Registrar el intento ANTES de llamar al proveedor (si el proceso se corta, queda para reconciliar).
  let attemptId: string;
  try {
    attemptId = await prisma.$transaction(async (tx) => {
      const attempt = await tx.invoiceAttempt.create({
        data: {
          studyId: invoice.studyId,
          taxpayerId: invoice.taxpayerId,
          environment: invoice.environment,
          idempotencyKey,
          requestHash: hash,
          invoiceId: invoice.id,
          status: "EN_PROCESO",
        },
      });
      const { count } = await tx.invoice.updateMany({
        where: { id: invoice.id, status: INVOICE_STATUS.BORRADOR },
        data: { status: INVOICE_STATUS.EN_PROCESO },
      });
      if (count !== 1) throw new Error("NO_ES_BORRADOR");
      return attempt.id;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      // Otro pedido con la misma clave llegó primero (doble clic).
      return (await previous()) ?? { ok: false, message: "La emisión ya está en proceso." };
    }
    if (err instanceof Error && err.message === "NO_ES_BORRADOR") {
      return { ok: false, message: "La factura ya se está emitiendo o ya fue emitida. Actualizá la página." };
    }
    throw err;
  }

  // 2a. Emisor habilitado para ARCA (WSFEv1): CAE real (en homologación, de prueba).
  if (arca) {
    const r = await emitWithArca(invoice, arca, user.id, credit?.associated);
    await prisma.invoiceAttempt.update({
      where: { id: attemptId },
      data: r.status === INVOICE_STATUS.BORRADOR ? { status: "FALLIDO", error: r.message.slice(0, 300) } : { status: "COMPLETADO", resultStatus: r.status },
    });
    return { ok: r.ok, message: r.message, invoiceId: invoice.id };
  }

  // 2. Llamar al proveedor fuera de cualquier transacción.
  const provider = getInvoiceProvider(invoice.environment);
  let result: IssueResult;
  try {
    result = await provider.issue({
      invoiceId: invoice.id,
      taxpayerId: invoice.taxpayerId,
      environment: invoice.environment,
      pointOfSale: invoice.pointOfSale ?? DEMO_POINT_OF_SALE,
      invoiceType: invoice.invoiceType ?? MONOTRIBUTO_INVOICE_TYPE,
      totalCents: invoice.amountCents,
      simulateRejection,
    });
  } catch (err) {
    // El simulador no envía nada afuera: si falla, es seguro volver a borrador.
    const message = err instanceof Error ? err.message : "Error desconocido";
    await prisma.$transaction([
      prisma.invoiceAttempt.update({ where: { id: attemptId }, data: { status: "FALLIDO", error: message.slice(0, 300) } }),
      prisma.invoice.update({ where: { id: invoice.id }, data: { status: INVOICE_STATUS.BORRADOR } }),
    ]);
    return { ok: false, message: `No se pudo emitir: ${message}` };
  }

  // 3. Guardar el resultado.
  const updated = await prisma.$transaction(async (tx) => {
    const inv = await tx.invoice.update({
      where: { id: invoice.id },
      data:
        result.status === "SIMULADO"
          ? { status: INVOICE_STATUS.SIMULADO, number: result.number, issuedAt: result.issuedAt, rejectionReason: null }
          : { status: INVOICE_STATUS.RECHAZADO, rejectionReason: result.reason },
    });
    await tx.invoiceAttempt.update({ where: { id: attemptId }, data: { status: "COMPLETADO", resultStatus: inv.status } });
    await tx.auditEvent.create({
      data: {
        studyId: invoice.studyId,
        actorId: user.id,
        action: result.status === "SIMULADO" ? "INVOICE_SIMULATED" : "INVOICE_REJECTED",
        entity: "Invoice",
        entityId: invoice.id,
        detail: `${invoice.taxpayer.name}: ${formatARS(invoice.amountCents)} · ${provider.name}`,
      },
    });
    return inv;
  });

  return { ok: result.status === "SIMULADO", message: resultMessage(updated.status, updated), invoiceId: invoice.id };
}

export type InvoiceFilters = { status?: string; q?: string; from?: string; to?: string; page?: number };

export const PAGE_SIZE = 20;

/** Listado del facturador con filtros, orden estable y paginación. */
export async function listInvoices(taxpayerId: string, filters: InvoiceFilters, pageSize: number = PAGE_SIZE) {
  const where: Prisma.InvoiceWhereInput = {
    taxpayerId,
    environment: APP_MODE,
    source: INVOICE_SOURCE.FACTURADOR,
  };
  if (filters.status && (Object.values(INVOICE_STATUS) as string[]).includes(filters.status)) where.status = filters.status;
  const q = filters.q?.trim().slice(0, 100);
  if (q) where.OR = [{ recipientName: { contains: q } }, { description: { contains: q } }];
  if (filters.from && isValidYmd(filters.from)) where.issueDate = { ...(where.issueDate as object), gte: filters.from };
  if (filters.to && isValidYmd(filters.to)) where.issueDate = { ...(where.issueDate as object), lte: filters.to };

  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const [total, rows] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where,
      orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Cómo se muestra un receptor guardado: el alias (si tiene) y entre paréntesis la razón social. */
export function recipientLabel(r: { name: string; alias: string | null }): string {
  return r.alias && r.alias !== r.name ? `${r.alias} (${r.name})` : r.name;
}

/** Receptor ya guardado con ese documento para el contribuyente (para ofrecer reutilizarlo en lugar de duplicarlo). */
export async function findSavedRecipient(taxpayerId: string, docType: string, docNumber: string) {
  return prisma.invoiceRecipient.findFirst({ where: { taxpayerId, docType, docNumber } });
}

export async function listRecipients(taxpayerId: string) {
  const rows = await prisma.invoiceRecipient.findMany({ where: { taxpayerId }, take: 200 });
  return rows.sort((a, b) => recipientLabel(a).localeCompare(recipientLabel(b), "es"));
}

/** "Verificar con ARCA" de una factura pendiente (web y bot). */
export async function verifyInvoice(user: CurrentUser, invoiceId: string): Promise<BillingResult> {
  const invoice = await getAuthorizedInvoice(user, invoiceId);
  if (!invoice) return { ok: false, message: "No encontramos la factura." };
  const r = await verifyPendingInvoice(invoice, user.id);
  return { ok: r.ok, message: r.message, invoiceId: invoice.id };
}

// ───────────── Nota de crédito C ─────────────
// Anula por completo una factura C emitida (simulada o autorizada por ARCA). Copia receptor y conceptos, lleva la fecha
// de hoy y un motivo, y se emite por el mismo camino que la factura: si la factura tiene CAE, la nota de crédito se pide
// a ARCA en el mismo ambiente (con la factura asociada); si fue simulada, se simula. Una sola por factura.

export const CREDIT_REASON_MIN = 5;
export const CREDIT_REASON_MAX = 300;
const CREDITABLE: string[] = [INVOICE_STATUS.SIMULADO, INVOICE_STATUS.AUTORIZADO];
const CREDIT_DONE: string[] = [INVOICE_STATUS.SIMULADO, INVOICE_STATUS.AUTORIZADO];

type CreditRoute =
  | { ok: true; arca: ReturnType<typeof wsfeFor>; associated?: AssociatedInvoice }
  | { ok: false; message: string };

/** Cómo se emite una nota de crédito: depende de cómo se emitió la factura que anula. */
async function creditNoteRoute(note: { creditForId: string | null; studyId: string }): Promise<CreditRoute> {
  const original = note.creditForId
    ? await prisma.invoice.findFirst({ where: { id: note.creditForId, studyId: note.studyId }, include: { taxpayer: true } })
    : null;
  if (!original || !CREDITABLE.includes(original.status)) return { ok: false, message: "No encontramos la factura que anula esta nota de crédito." };
  if (original.status === INVOICE_STATUS.SIMULADO) return { ok: true, arca: null };
  const setup = wsfeFor(original.taxpayer.cuit);
  if (!setup || setup.client.env !== original.arcaEnv || original.pointOfSale === null || original.number === null) {
    return {
      ok: false,
      message: "La factura se autorizó en ARCA y hoy la conexión con ARCA no está activa para este emisor (o es de otro ambiente): no se puede emitir la nota de crédito.",
    };
  }
  return { ok: true, arca: setup, associated: { pointOfSale: original.pointOfSale, number: original.number, date: original.issueDate } };
}

/** Nota de crédito de una factura (la que esté en curso o emitida), o null. */
export async function getCreditNoteFor(invoiceId: string) {
  return prisma.invoice.findFirst({ where: { creditForId: invoiceId, invoiceType: CREDIT_NOTE_TYPE }, orderBy: { createdAt: "desc" } });
}

/** Por qué una factura no se puede anular con nota de crédito (null = se puede). */
export function creditNoteProblem(invoice: { source: string; invoiceType: string | null; status: string }): string | null {
  if (invoice.source !== INVOICE_SOURCE.FACTURADOR) return "Solo se anulan facturas hechas con el facturador.";
  if (isCreditNote(invoice)) return "Una nota de crédito no se anula con otra.";
  if (!CREDITABLE.includes(invoice.status)) return "Solo se puede anular una factura emitida.";
  return null;
}

/**
 * Anula una factura con una nota de crédito C por el total. Idempotente con la misma clave (doble clic).
 * Si ya hay una nota de crédito rechazada o sin emitir, se reutiliza; si ya hay una emitida, no se hace otra.
 */
export async function createCreditNote(user: CurrentUser, invoiceId: string, reasonRaw: string, idempotencyKey: string): Promise<BillingResult> {
  if (!/^[\w-]{8,100}$/.test(idempotencyKey)) return { ok: false, message: "Pedido inválido. Recargá la página." };
  const original = await getAuthorizedInvoice(user, invoiceId);
  if (!original) return { ok: false, message: "No encontramos la factura." };
  const problem = creditNoteProblem(original);
  if (problem) return { ok: false, message: problem };
  const reason = reasonRaw.trim().replace(/\s+/g, " ");
  if (reason.length < CREDIT_REASON_MIN || reason.length > CREDIT_REASON_MAX) {
    return { ok: false, message: `Escribí el motivo de la anulación (${CREDIT_REASON_MIN} a ${CREDIT_REASON_MAX} caracteres).`, fieldErrors: { reason: "Escribí el motivo." } };
  }
  const route = await creditNoteRoute({ creditForId: original.id, studyId: original.studyId });
  if (!route.ok) return { ok: false, message: route.message };

  // Bloqueo por factura: dos pedidos a la vez no crean dos notas de crédito.
  const prepared = await withArcaLock(`nc|${original.id}`, async (): Promise<BillingResult> => {
    const existing = await getCreditNoteFor(original.id);
    if (existing && CREDIT_DONE.includes(existing.status)) {
      const nro = formatInvoiceNumber(existing.invoiceType, existing.pointOfSale, existing.number);
      return { ok: false, message: `Esta factura ya está anulada con la nota de crédito ${nro}.`, invoiceId: existing.id };
    }
    if (existing && (existing.status === INVOICE_STATUS.EN_PROCESO || existing.status === INVOICE_STATUS.PENDIENTE_VERIFICACION)) {
      return { ok: true, message: "La nota de crédito ya se está emitiendo.", invoiceId: existing.id };
    }
    if (existing) {
      // Rechazada o en borrador: se reutiliza con el motivo nuevo y la fecha de hoy.
      await prisma.invoice.update({
        where: { id: existing.id },
        data: { status: INVOICE_STATUS.BORRADOR, creditReason: reason, issueDate: todayAR(), rejectionReason: null, arcaResult: null, arcaObservations: null },
      });
      return { ok: true, message: "", invoiceId: existing.id };
    }
    const created = await prisma.invoice.create({
      data: {
        studyId: original.studyId,
        taxpayerId: original.taxpayerId,
        issueDate: todayAR(),
        recipientId: original.recipientId,
        recipientName: original.recipientName,
        recipientDocType: original.recipientDocType,
        recipientDocNumber: original.recipientDocNumber,
        recipientTaxCondition: original.recipientTaxCondition,
        description: `Anula ${formatInvoiceNumber(original.invoiceType, original.pointOfSale, original.number)}`.slice(0, 200),
        amountCents: original.amountCents,
        status: INVOICE_STATUS.BORRADOR,
        source: INVOICE_SOURCE.FACTURADOR,
        environment: original.environment,
        invoiceType: CREDIT_NOTE_TYPE,
        pointOfSale: original.pointOfSale,
        createdById: user.id,
        creditForId: original.id,
        creditReason: reason,
        items: {
          create: original.items.map((it) => ({
            position: it.position,
            description: it.description,
            quantityMilli: it.quantityMilli,
            unitPriceCents: it.unitPriceCents,
            subtotalCents: it.subtotalCents,
          })),
        },
      },
    });
    await prisma.auditEvent.create({
      data: {
        studyId: user.studyId,
        actorId: user.id,
        action: "CREDIT_NOTE_CREATE",
        entity: "Invoice",
        entityId: created.id,
        detail: `Anula ${formatInvoiceNumber(original.invoiceType, original.pointOfSale, original.number)} (${formatARS(original.amountCents)}). Motivo: ${reason}`.slice(0, 500),
      },
    });
    return { ok: true, message: "", invoiceId: created.id };
  });
  if (!prepared.ok || !prepared.invoiceId || prepared.message) return prepared;
  const emitted = await emitInvoice(user, prepared.invoiceId, idempotencyKey, false);
  return { ...emitted, invoiceId: prepared.invoiceId };
}
