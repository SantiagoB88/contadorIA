import type { Invoice, Taxpayer } from "@prisma/client";
import { prisma } from "@/lib/db";
import { INVOICE_STATUS } from "@/lib/constants";
import { addDaysYmd, formatDateAR } from "@/lib/dates";
import { formatARS } from "@/lib/money";
import { ArcaError } from "@/providers/arca/wsaa";
import { CBTE_FACTURA_C, type CaeRequest, type WsfeMessage } from "@/providers/arca/wsfe";
import { wsfeFor, type WsfeSetup } from "@/providers/arca/wsfe-setup";
import { LockBusyError, withArcaLock } from "./arca-lock";

// Emisión de la factura C contra ARCA (WSFEv1). La llama emitInvoice cuando el emisor está habilitado
// (ARCA_WSFE_ENV + ARCA_WSFE_CUITS); los demás siguen en simulación.
//
// Orden seguro:
// 1. bloqueo por emisor + punto de venta + tipo (dos emisiones a la vez no toman el mismo número);
// 2. FECompUltimoAutorizado → número = último + 1, y se guarda ANTES de pedir el CAE (con la fecha del pedido);
// 3. FECAESolicitar: A → autorizada con CAE y vencimiento; R → rechazada (el número no se consume);
//    sin respuesta → "Pendiente de verificación": ARCA pudo haberla autorizado, así que antes de reintentar se consulta
//    ese número con FECompConsultar (verifyPendingInvoice). Nunca se reemite a ciegas.

type FullInvoice = Invoice & { taxpayer: Taxpayer };
export type ArcaEmitResult = { ok: boolean; message: string; status: string };

const DOC_TYPE: Record<string, number> = { CUIT: 80, DNI: 96, SIN_IDENTIFICAR: 99 };
// CondicionIVAReceptorId (RG 5616): 1 responsable inscripto · 4 exento · 5 consumidor final · 6 monotributo.
const VAT_CONDITION: Record<string, number> = { RESPONSABLE_INSCRIPTO: 1, EXENTO: 4, CONSUMIDOR_FINAL: 5, MONOTRIBUTO: 6 };

const lockKey = (cuit: string, setup: WsfeSetup) => `${setup.client.env}|${cuit}|${setup.pointOfSale}|${CBTE_FACTURA_C}`;
const envLabel = (env: string | null) => (env === "PRODUCCION" ? "" : " en homologación (prueba de ARCA, sin validez fiscal)");
const joinMsgs = (m: WsfeMessage[]) => m.map((e) => `${e.code} ${e.msg}`.trim()).join(" · ");

export function arcaAuthorizedMessage(inv: { pointOfSale: number | null; number: number | null; cae: string | null; caeDueDate: string | null; arcaEnv: string | null }) {
  const nro = `C ${String(inv.pointOfSale ?? 0).padStart(5, "0")}-${String(inv.number ?? 0).padStart(8, "0")}`;
  return `Factura ${nro} autorizada por ARCA${envLabel(inv.arcaEnv)}. CAE ${inv.cae}, vence el ${inv.caeDueDate ? formatDateAR(inv.caeDueDate) : "—"}.`;
}
export const PENDING_MESSAGE =
  "ARCA no respondió a tiempo y la factura pudo haber quedado autorizada. Antes de volver a emitirla la consultamos: tocá Verificar con ARCA en unos minutos.";

function caeRequest(inv: FullInvoice, setup: WsfeSetup, number: number): CaeRequest {
  const first = `${inv.issueDate.slice(0, 7)}-01`;
  return {
    pointOfSale: setup.pointOfSale,
    cbteType: CBTE_FACTURA_C,
    number,
    concept: setup.concept,
    docType: DOC_TYPE[inv.recipientDocType ?? "SIN_IDENTIFICAR"] ?? 99,
    docNumber: inv.recipientDocType === "SIN_IDENTIFICAR" ? "0" : (inv.recipientDocNumber ?? "0"),
    date: inv.issueDate,
    totalCents: inv.amountCents,
    serviceFrom: first,
    serviceTo: inv.issueDate,
    paymentDue: addDaysYmd(inv.issueDate, 0),
    receiverVatCondition: VAT_CONDITION[inv.recipientTaxCondition ?? "CONSUMIDOR_FINAL"] ?? 5,
  };
}

/** Pide el CAE. La factura ya está EN_PROCESO (lo marca emitInvoice con su intento). */
export async function emitWithArca(inv: FullInvoice, setup: WsfeSetup, actorId: string): Promise<ArcaEmitResult> {
  const cuit = inv.taxpayer.cuit;
  const backToDraft = (message: string) =>
    prisma.invoice
      .update({ where: { id: inv.id }, data: { status: INVOICE_STATUS.BORRADOR, number: null, arcaRequestedAt: null, arcaEnv: null } })
      .then(() => ({ ok: false, message, status: INVOICE_STATUS.BORRADOR }));
  try {
    return await withArcaLock(lockKey(cuit, setup), async () => {
      let last: number;
      try {
        last = await setup.client.lastAuthorized(cuit, setup.pointOfSale, CBTE_FACTURA_C);
      } catch (err) {
        return backToDraft(`No se pudo consultar ARCA (no se pidió el CAE): ${err instanceof Error ? err.message : "error"}. Podés reintentar.`);
      }
      const number = last + 1;
      await prisma.invoice.update({
        where: { id: inv.id },
        data: { arcaEnv: setup.client.env, pointOfSale: setup.pointOfSale, invoiceType: "C", number, arcaRequestedAt: new Date() },
      });
      let resp;
      try {
        resp = await setup.client.requestCae(cuit, caeRequest(inv, setup, number));
      } catch (err) {
        // Se perdió la respuesta: pudo haber quedado autorizada. No se vuelve a borrador.
        await prisma.invoice.update({ where: { id: inv.id }, data: { status: INVOICE_STATUS.PENDIENTE_VERIFICACION } });
        await audit(inv, actorId, "INVOICE_ARCA_PENDING", `${number}: ${err instanceof Error ? err.message : "sin respuesta"}`);
        return { ok: false, message: PENDING_MESSAGE, status: INVOICE_STATUS.PENDIENTE_VERIFICACION };
      }
      if (resp.result === "A") {
        const updated = await prisma.invoice.update({
          where: { id: inv.id },
          data: {
            status: INVOICE_STATUS.AUTORIZADO,
            cae: resp.cae,
            caeDueDate: resp.caeDueDate,
            arcaResult: "A",
            arcaObservations: joinMsgs(resp.observations) || null,
            issuedAt: new Date(),
            rejectionReason: null,
          },
        });
        await audit(inv, actorId, "INVOICE_AUTHORIZED", `${number} · CAE ${resp.cae} · ${formatARS(inv.amountCents)}`);
        return { ok: true, message: arcaAuthorizedMessage(updated), status: INVOICE_STATUS.AUTORIZADO };
      }
      const reason = joinMsgs([...resp.errors, ...resp.observations]) || "ARCA rechazó el comprobante sin detalle.";
      await prisma.invoice.update({
        where: { id: inv.id },
        data: { status: INVOICE_STATUS.RECHAZADO, number: null, arcaResult: resp.result, rejectionReason: reason, arcaObservations: reason },
      });
      await audit(inv, actorId, "INVOICE_REJECTED", `ARCA: ${reason}`);
      return { ok: false, message: `ARCA rechazó la factura: ${reason}`, status: INVOICE_STATUS.RECHAZADO };
    });
  } catch (err) {
    if (err instanceof LockBusyError) return backToDraft(err.message);
    throw err;
  }
}

/**
 * Factura "Pendiente de verificación": se consulta ese número en ARCA antes de cualquier reintento.
 * Autorizada con el mismo total → queda AUTORIZADO con el CAE de ARCA. No está → vuelve a borrador para reintentar.
 */
export async function verifyPendingInvoice(inv: FullInvoice, actorId: string): Promise<ArcaEmitResult> {
  if (inv.status !== INVOICE_STATUS.PENDIENTE_VERIFICACION || inv.number === null || inv.pointOfSale === null) {
    return { ok: false, message: "La factura no está pendiente de verificación.", status: inv.status };
  }
  const setup = wsfeFor(inv.taxpayer.cuit);
  if (!setup || setup.client.env !== inv.arcaEnv) {
    return { ok: false, message: "La conexión con ARCA no está configurada para este emisor: no se puede verificar.", status: inv.status };
  }
  const cuit = inv.taxpayer.cuit;
  const number = inv.number;
  try {
    return await withArcaLock(lockKey(cuit, setup), async () => {
      const found = await setup.client.consult(cuit, inv.pointOfSale!, CBTE_FACTURA_C, number);
      if (found && found.cae && found.totalCents === inv.amountCents) {
        const updated = await prisma.invoice.update({
          where: { id: inv.id },
          data: { status: INVOICE_STATUS.AUTORIZADO, cae: found.cae, caeDueDate: found.caeDueDate, arcaResult: "A", issuedAt: new Date() },
        });
        await audit(inv, actorId, "INVOICE_AUTHORIZED", `${number} · CAE ${found.cae} (verificada después)`);
        return { ok: true, message: `${arcaAuthorizedMessage(updated)} (estaba autorizada: no se volvió a emitir)`, status: INVOICE_STATUS.AUTORIZADO };
      }
      const detail = found
        ? `ARCA tiene otro comprobante con el número ${number} (total ${formatARS(found.totalCents)}).`
        : `ARCA no tiene autorizado el número ${number}.`;
      await prisma.invoice.update({
        where: { id: inv.id },
        data: { status: INVOICE_STATUS.BORRADOR, number: null, arcaRequestedAt: null, arcaEnv: null, rejectionReason: null },
      });
      await audit(inv, actorId, "INVOICE_ARCA_VERIFIED", detail);
      return { ok: false, message: `${detail} La factura volvió a borrador: podés emitirla de nuevo.`, status: INVOICE_STATUS.BORRADOR };
    });
  } catch (err) {
    if (err instanceof LockBusyError || err instanceof ArcaError) {
      return { ok: false, message: `Todavía no pudimos verificar con ARCA (${err.message}). Probá de nuevo en unos minutos.`, status: inv.status };
    }
    throw err;
  }
}

async function audit(inv: FullInvoice, actorId: string, action: string, detail: string) {
  await prisma.auditEvent.create({ data: { studyId: inv.studyId, actorId, action, entity: "Invoice", entityId: inv.id, detail: `${inv.taxpayer.name}: ${detail}` } });
}
