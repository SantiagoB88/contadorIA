import { formatARS } from "@/lib/money";

// Identificación del consumidor final: a partir de este importe por comprobante, ARCA exige el DNI o CUIT del
// comprador (no se puede facturar "sin identificar"). Hoy: $10.000.000 (RG 5700/2025 según la información
// publicada; las fuentes consultadas el 30/11/2026 coinciden en el monto pero no todas citan la misma resolución).
// Validarlo con el estudio y, si ARCA lo cambia, actualizar solo esta constante.
export const CONSUMER_ID_THRESHOLD_CENTS = 10_000_000_00n;

/** Mensaje si el comprobante necesita identificar al comprador; null si no. */
export function consumerIdProblem(docType: string | null | undefined, totalCents: bigint): string | null {
  if ((docType ?? "SIN_IDENTIFICAR") !== "SIN_IDENTIFICAR") return null;
  if (totalCents < CONSUMER_ID_THRESHOLD_CENTS) return null;
  return `Desde ${formatARS(CONSUMER_ID_THRESHOLD_CENTS)} ARCA exige identificar al consumidor final: cargá su DNI o CUIT.`;
}
