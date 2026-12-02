import { prisma } from "@/lib/db";
import { INVOICE_STATUS, MONOTRIBUTO_INVOICE_TYPE } from "@/lib/constants";
import { wsfeFor } from "@/providers/arca/wsfe-setup";

// Cómo se emite hoy para un CUIT: la misma decisión que toma emitInvoice al confirmar (wsfeFor). Las pantallas usan
// esto para no decir "simulada" cuando en realidad se pide el CAE a ARCA (y al revés).

export type BillingMode = "PRODUCCION" | "HOMOLOGACION" | "SIMULADO";

export function billingModeFor(cuit: string): { mode: BillingMode; pointOfSale: number | null } {
  const setup = wsfeFor(cuit);
  if (!setup) return { mode: "SIMULADO", pointOfSale: null };
  return { mode: setup.client.env === "PRODUCCION" ? "PRODUCCION" : "HOMOLOGACION", pointOfSale: setup.pointOfSale };
}

type Notice = { tone: "info" | "warning"; title: string; text: string; confirm: string };

export const BILLING_MODE_NOTICE: Record<BillingMode, Notice> = {
  PRODUCCION: {
    tone: "info",
    title: "Facturación con ARCA",
    text: "Las facturas se emiten con ARCA: al confirmar se pide el CAE y la factura tiene validez fiscal. Una autorizada no se puede borrar; si sale con un error, se anula con una nota de crédito.",
    confirm:
      "Al confirmar se pide el CAE a ARCA: es una factura real, con validez fiscal, y suma en tus ingresos. No se puede borrar; si tiene un error, se anula con una nota de crédito. Revisá bien los datos.",
  },
  HOMOLOGACION: {
    tone: "warning",
    title: "Facturación de prueba con ARCA (homologación)",
    text: "Las facturas se piden a ARCA en su ambiente de prueba: tienen un CAE de prueba, sin validez fiscal, y no suman en tus ingresos.",
    confirm: "Al confirmar se pide un CAE de prueba a ARCA (homologación): sin validez fiscal y no suma en tus ingresos.",
  },
  SIMULADO: {
    tone: "warning",
    title: "Facturación sin conexión con ARCA",
    text: "La facturación de este CUIT todavía no está conectada con ARCA: los comprobantes se emiten en forma simulada, sin CAE y sin validez fiscal.",
    confirm:
      "La emisión es simulada: se asigna un número interno y queda en el historial, pero no se envía nada a ARCA (sin CAE y sin validez fiscal).",
  },
};

/**
 * Fecha mínima que acepta ARCA para la próxima factura de este emisor: la de la última autorizada en el mismo ambiente,
 * punto de venta y tipo (según lo guardado en la base). null si factura simulado o todavía no hay ninguna.
 * Sirve para avisar en pantalla; al emitir se vuelve a controlar contra ARCA (arca-emit.ts).
 */
export async function arcaMinDate(taxpayerId: string, cuit: string): Promise<{ date: string; number: number } | null> {
  const setup = wsfeFor(cuit);
  if (!setup) return null;
  const last = await prisma.invoice.findFirst({
    where: { taxpayerId, status: INVOICE_STATUS.AUTORIZADO, arcaEnv: setup.client.env, pointOfSale: setup.pointOfSale, invoiceType: MONOTRIBUTO_INVOICE_TYPE, number: { not: null } },
    orderBy: { number: "desc" },
    select: { issueDate: true, number: true },
  });
  return last && last.number ? { date: last.issueDate, number: last.number } : null;
}

/** Texto para el campo de fecha cuando ARCA pone un piso. */
export function arcaMinDateHint(min: { date: string; number: number } | null): string | undefined {
  if (!min) return undefined;
  const [y, m, d] = min.date.split("-");
  return `No puede ser anterior al ${d}/${m}/${y}: es la fecha de tu última factura autorizada por ARCA (N° ${min.number}) y ARCA exige que vayan en orden.`;
}
