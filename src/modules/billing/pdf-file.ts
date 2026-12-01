import { prisma } from "@/lib/db";
import { formatDateAR } from "@/lib/dates";
import { INVOICE_SOURCE, INVOICE_STATUS } from "@/lib/constants";
import type { CurrentUser } from "@/lib/auth";
import { formatInvoiceNumber, getAuthorizedInvoice } from "./service";
import { buildInvoicePdf, invoicePdfFileName } from "./pdf";

// El PDF de un comprobante, igual para la descarga web y para el adjunto de WhatsApp. Siempre se arma desde lo
// guardado (nunca se pide otro CAE) y siempre pasa por getAuthorizedInvoice: solo quien tiene acceso hoy lo recibe.

export type InvoicePdfFile = { bytes: Uint8Array; fileName: string; status: string; arcaEnv: string | null };

export async function authorizedInvoicePdf(user: CurrentUser, invoiceId: string): Promise<InvoicePdfFile | null> {
  const invoice = await getAuthorizedInvoice(user, invoiceId);
  if (!invoice || invoice.source !== INVOICE_SOURCE.FACTURADOR) return null;
  if (invoice.status !== INVOICE_STATUS.SIMULADO && invoice.status !== INVOICE_STATUS.AUTORIZADO) return null;
  // Nota de crédito: la factura que anula va impresa como comprobante asociado.
  const original = invoice.creditForId ? await prisma.invoice.findFirst({ where: { id: invoice.creditForId, studyId: invoice.studyId } }) : null;
  const associatedText = original
    ? `Factura ${formatInvoiceNumber(original.invoiceType, original.pointOfSale, original.number)} del ${formatDateAR(original.issueDate)}`
    : null;
  const bytes = await buildInvoicePdf({ ...invoice, associatedText });
  return { bytes, fileName: invoicePdfFileName(invoice), status: invoice.status, arcaEnv: invoice.arcaEnv };
}
