// Tipos de comprobante del facturador (sin dependencias: lo usan el servidor, el PDF y las pantallas).
// - "C": factura C (código 11 en ARCA).
// - "NC": nota de crédito C (código 13). Anula por completo una factura C ya emitida (Invoice.creditForId).
//   Se guarda con importe positivo, como la pide ARCA; en los totales de ingresos resta (signedInvoiceCents).

export const INVOICE_TYPE_C = "C";
export const CREDIT_NOTE_TYPE = "NC";

/** Código de ARCA (WSFEv1, tabla de tipos de comprobante) de cada tipo. */
export const ARCA_CBTE_TYPE: Record<string, number> = { [INVOICE_TYPE_C]: 11, [CREDIT_NOTE_TYPE]: 13 };

export const isCreditNote = (inv: { invoiceType: string | null }) => inv.invoiceType === CREDIT_NOTE_TYPE;

/** Importe con signo para sumar ingresos: la nota de crédito resta. */
export const signedInvoiceCents = (inv: { invoiceType: string | null; amountCents: bigint }) =>
  isCreditNote(inv) ? -inv.amountCents : inv.amountCents;

/** "Factura C" o "Nota de crédito C". */
export const invoiceKindLabel = (inv: { invoiceType: string | null }) => (isCreditNote(inv) ? "Nota de crédito C" : "Factura C");

/** Prefijo del número: "C" o "NC C". */
export const invoiceTypePrefix = (type: string | null) => (type === CREDIT_NOTE_TYPE ? "NC C" : type);
