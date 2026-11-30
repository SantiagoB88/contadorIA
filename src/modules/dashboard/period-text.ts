import { formatARS } from "@/lib/money";
import { formatDateAR } from "@/lib/dates";
import type { DashboardData, PeriodMetric } from "./metrics";

// Textos de facturación de un período, compartidos por el bot (Mi resumen) y la web (tarjetas del tablero).
// Tres situaciones, sin falsos ceros:
// - CONFIRMADO: cobertura completa. Si no hubo movimientos, "Facturación del período: $0" (es un cero real).
// - PARCIAL: hay movimientos pero falta información de una parte del período → importe identificado, marcado parcial.
// - SIN_INFORMACION: no hay datos (o la cobertura es parcial y no se identificó ningún comprobante).

export type BillingSituation = "CONFIRMADO" | "PARCIAL" | "SIN_INFORMACION";

export const NO_INFO = "No hay información disponible para este período.";

export function billingSituation(p: PeriodMetric): BillingSituation {
  if (p.totalCents === null || p.coverage === "SIN_DATOS") return "SIN_INFORMACION";
  if (p.coverage === "COMPLETA") return "CONFIRMADO";
  return p.invoiceCount > 0 ? "PARCIAL" : "SIN_INFORMACION";
}

/** Renglón principal: lo que se ve en grande. */
export function billingHeadline(p: PeriodMetric): string {
  const s = billingSituation(p);
  if (s === "SIN_INFORMACION") return NO_INFO;
  return `Facturación del período: ${formatARS(p.totalCents!)}${s === "PARCIAL" ? " (parcial)" : ""}`;
}

/** Explicación concreta: qué dato hay y, si corresponde, qué puede hacer la persona. */
export function billingDetail(p: PeriodMetric, coverage: DashboardData["coverage"]): string {
  const s = billingSituation(p);
  const n = `${p.invoiceCount} ${p.invoiceCount === 1 ? "comprobante" : "comprobantes"}`;
  if (s === "CONFIRMADO") {
    return p.invoiceCount === 0 ? "No hubo facturas en este período (la información está completa)." : `${n}. La información del período está completa.`;
  }
  if (s === "PARCIAL") {
    return `Identificamos ${n}, pero ${coverage ? `la información completa está desde el ${formatDateAR(coverage.fromDate)}` : "falta información de una parte del período"}: el total puede ser mayor.`;
  }
  if (!coverage) {
    return "Todavía no hay facturación registrada para este contribuyente. Las facturas que emitas desde ContadorIA aparecen solas; las de otros sistemas las incorpora el estudio.";
  }
  return `Tenemos tu facturación desde el ${formatDateAR(coverage.fromDate)}${coverage.complete ? "" : " (todavía incompleta)"}. Para meses anteriores, consultá con el estudio.`;
}

/** Vencimientos sin datos: qué significa y qué hacer. */
export const DUE_NO_DATA =
  "Todavía no hay vencimientos informados. Que no figure ninguno no significa que no tengas: consultá tu próximo vencimiento con el estudio.";

/** Categoría registrada que el estudio todavía no informó. */
export const CATEGORY_NOT_SET = "todavía no informada por el estudio";
