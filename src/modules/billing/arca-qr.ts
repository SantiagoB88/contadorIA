import QRCode from "qrcode";
import { ARCA_CBTE_TYPE } from "./kinds";
import { CBTE_FACTURA_C } from "@/providers/arca/wsfe";

// Código QR de ARCA para comprobantes electrónicos (RG 4892/2020, "Especificaciones del código QR", versión 1).
// El QR es la URL https://www.afip.gob.ar/fe/qr/?p= seguida de un JSON en base64 con los datos del comprobante.
// Solo existe para facturas autorizadas (con CAE): una simulación no lleva QR.

export const ARCA_QR_URL = "https://www.afip.gob.ar/fe/qr/";

// Tipo de documento del receptor según ARCA (los mismos códigos que se mandan al pedir el CAE).
export const ARCA_DOC_TYPE: Record<string, number> = { CUIT: 80, DNI: 96, SIN_IDENTIFICAR: 99 };

export type QrInvoice = {
  issueDate: string; // YYYY-MM-DD
  pointOfSale: number | null;
  number: number | null;
  amountCents: bigint;
  recipientDocType: string | null;
  recipientDocNumber: string | null;
  cae?: string | null;
  /** "C" (factura) o "NC" (nota de crédito). Sin dato, factura C. */
  invoiceType?: string | null;
  taxpayer: { cuit: string };
};

/** Datos del QR, o null si a la factura le falta algo indispensable (no se arma un QR incompleto). */
export function arcaQrData(inv: QrInvoice): Record<string, string | number> | null {
  if (!inv.cae || !/^\d{14}$/.test(inv.cae) || !inv.pointOfSale || !inv.number || !/^\d{11}$/.test(inv.taxpayer.cuit)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inv.issueDate)) return null;
  const cents = inv.amountCents;
  const sign = cents < 0n ? "-" : "";
  const abs = cents < 0n ? -cents : cents;
  const data: Record<string, string | number> = {
    ver: 1,
    fecha: inv.issueDate,
    cuit: Number(inv.taxpayer.cuit),
    ptoVta: inv.pointOfSale,
    tipoCmp: ARCA_CBTE_TYPE[inv.invoiceType ?? ""] ?? CBTE_FACTURA_C,
    nroCmp: inv.number,
    // Importe con dos decimales, sin pasar por coma flotante.
    importe: Number(`${sign}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`),
    moneda: "PES",
    ctz: 1,
  };
  const docType = ARCA_DOC_TYPE[inv.recipientDocType ?? "SIN_IDENTIFICAR"] ?? 99;
  const docNumber = (inv.recipientDocNumber ?? "").replace(/\D/g, "");
  if (docType !== 99 && docNumber) {
    data.tipoDocRec = docType;
    data.nroDocRec = Number(docNumber);
  }
  data.tipoCodAut = "E"; // E = CAE
  data.codAut = Number(inv.cae);
  return data;
}

/** URL que va dentro del QR, o null si no corresponde. */
export function arcaQrUrl(inv: QrInvoice): string | null {
  const data = arcaQrData(inv);
  if (!data) return null;
  return `${ARCA_QR_URL}?p=${Buffer.from(JSON.stringify(data), "utf8").toString("base64")}`;
}

/** Matriz del QR (true = módulo oscuro) para dibujarla en el PDF sin imágenes intermedias. */
export function qrMatrix(text: string): boolean[][] {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const rows: boolean[][] = [];
  for (let r = 0; r < size; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < size; c++) row.push(!!qr.modules.get(r, c));
    rows.push(row);
  }
  return rows;
}
