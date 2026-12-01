import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { ARCA_CBTE_TYPE, isCreditNote } from "./kinds";
import { DOC_TYPE_LABEL, TAX_CONDITION_LABEL } from "@/lib/constants";
import { formatCuit } from "@/lib/cuit";
import { formatDateAR, formatDateTimeAR } from "@/lib/dates";
import { formatARS, formatQuantity } from "@/lib/money";
import { arcaQrUrl, qrMatrix } from "./arca-qr";

// PDF del comprobante (A4). Pensado para leerse también en el celular: letra, número, fecha y total grandes;
// emisor y receptor en dos bloques; importes alineados a la derecha; CAE y vencimiento juntos.
//
// El ambiente sale del registro de la factura, nunca de la configuración actual: una prueba de homologación sigue
// marcada como prueba aunque mañana la aplicación pase a producción.
//   PRODUCCION   comprobante válido: CAE y QR de ARCA.
//   HOMOLOGACION prueba de ARCA: franja "HOMOLOGACIÓN · SIN VALIDEZ FISCAL", CAE de prueba y SIN QR (el QR llevaría
//                al portal de producción, que no conoce comprobantes de prueba).
//   SIMULACION   modo DEMO, nunca pasó por ARCA: franja "SIMULACIÓN · SIN VALIDEZ FISCAL", sin CAE ni QR.

export type PdfInvoice = {
  invoiceType: string | null;
  pointOfSale: number | null;
  number: number | null;
  issueDate: string;
  issuedAt: Date | null;
  recipientName: string;
  recipientDocType: string | null;
  recipientDocNumber: string | null;
  recipientTaxCondition: string | null;
  amountCents: bigint;
  items: { description: string; quantityMilli: number; unitPriceCents: bigint; subtotalCents: bigint }[];
  taxpayer: { name: string; cuit: string; activity: string; startDate: string | null };
  status?: string;
  cae?: string | null;
  caeDueDate?: string | null;
  arcaEnv?: string | null;
  /** Período de los servicios informado a ARCA (YYYY-MM-DD). Solo se imprime si quedó guardado. */
  serviceFrom?: string | null;
  serviceTo?: string | null;
  // Nota de crédito: la factura que anula ("Factura C 00001-00000005 del 01/12/2026") y el motivo.
  associatedText?: string | null;
  creditReason?: string | null;
};

export type PdfMode = "PRODUCCION" | "HOMOLOGACION" | "SIMULACION";

/** Ambiente del comprobante según su propio registro. Autorizado sin ambiente conocido: se trata como prueba. */
export function pdfMode(inv: Pick<PdfInvoice, "status" | "cae" | "arcaEnv">): PdfMode {
  if (inv.status === "AUTORIZADO" && inv.cae) return inv.arcaEnv === "PRODUCCION" ? "PRODUCCION" : "HOMOLOGACION";
  return "SIMULACION";
}

export const PDF_BANNER: Record<Exclude<PdfMode, "PRODUCCION">, string> = {
  HOMOLOGACION: "HOMOLOGACIÓN · SIN VALIDEZ FISCAL",
  SIMULACION: "SIMULACIÓN · SIN VALIDEZ FISCAL",
};

const INK = rgb(0.09, 0.11, 0.14);
const MUTED = rgb(0.38, 0.41, 0.45);
const LINE = rgb(0.85, 0.87, 0.89);
const SOFT = rgb(0.96, 0.97, 0.98);
const WARN_BG = rgb(0.99, 0.89, 0.6);
const WARN_INK = rgb(0.45, 0.25, 0);

// Las fuentes estándar usan WinAnsi: se reemplazan caracteres fuera de ese juego para que no falle el PDF.
function safe(text: string): string {
  return text
    .replace(/[  -​ ]/g, " ") // espacios finos que usa Intl
    .replace(/[–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, "...")
    .replace(/[^\x20-\x7E¡-ÿ]/g, "?");
}

/** Corta un texto en líneas que entran en el ancho dado (también parte palabras larguísimas). */
export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of safe(text).split(/\r?\n/)) {
    let line = "";
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      while (font.widthOfTextAtSize(word, size) > width) {
        // Palabra más ancha que la columna (un código, una URL): se corta donde entre.
        if (line) {
          lines.push(line);
          line = "";
        }
        let cut = word.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > width) cut--;
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) line = candidate;
      else {
        if (line) lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines.length ? lines : [""];
}

type Fonts = { regular: PDFFont; bold: PDFFont };

function text(page: PDFPage, value: string, x: number, y: number, font: PDFFont, size: number, color: RGB = INK) {
  page.drawText(safe(value), { x, y, size, font, color });
}
function textRight(page: PDFPage, value: string, xRight: number, y: number, font: PDFFont, size: number, color: RGB = INK) {
  const t = safe(value);
  page.drawText(t, { x: xRight - font.widthOfTextAtSize(t, size), y, size, font, color });
}
function textCenter(page: PDFPage, value: string, xCenter: number, y: number, font: PDFFont, size: number, color: RGB = INK) {
  const t = safe(value);
  page.drawText(t, { x: xCenter - font.widthOfTextAtSize(t, size) / 2, y, size, font, color });
}

/** "00001-00000001" (sin el prefijo del tipo, que ya se ve en la letra y el título). */
const plainNumber = (pv: number | null, n: number | null) =>
  pv === null || n === null ? "Sin número" : `${String(pv).padStart(5, "0")}-${String(n).padStart(8, "0")}`;

/** Datos del receptor sin repetir: "Consumidor final" no aparece dos veces si es el nombre y la condición. */
export function recipientLines(inv: Pick<PdfInvoice, "recipientName" | "recipientDocType" | "recipientDocNumber" | "recipientTaxCondition">): string[] {
  const condition = TAX_CONDITION_LABEL[inv.recipientTaxCondition ?? ""] ?? "";
  const name = inv.recipientName.trim() || condition || "Sin nombre";
  const doc =
    inv.recipientDocType === "CUIT" && inv.recipientDocNumber
      ? `CUIT ${formatCuit(inv.recipientDocNumber)}`
      : inv.recipientDocNumber && inv.recipientDocType !== "SIN_IDENTIFICAR"
        ? `${DOC_TYPE_LABEL[inv.recipientDocType ?? ""] ?? "Documento"} ${inv.recipientDocNumber}`
        : "Documento: sin identificar";
  const lines = [name, doc];
  if (condition && condition.toLowerCase() !== name.toLowerCase()) lines.push(`Condición frente al IVA: ${condition}`);
  return lines;
}

export async function buildInvoicePdf(invoice: PdfInvoice): Promise<Uint8Array> {
  const mode = pdfMode(invoice);
  const credit = isCreditNote(invoice);
  const title = credit ? "NOTA DE CRÉDITO" : "FACTURA";
  const code = String(ARCA_CBTE_TYPE[invoice.invoiceType ?? ""] ?? 11).padStart(3, "0");
  const numberText = plainNumber(invoice.pointOfSale, invoice.number);

  const doc = await PDFDocument.create();
  const kindName = credit ? "Nota de crédito C" : "Factura C";
  doc.setTitle(mode === "PRODUCCION" ? `${kindName} ${numberText}` : `${kindName} ${numberText} (${mode === "HOMOLOGACION" ? "homologación" : "simulación"}, sin validez fiscal)`);
  doc.setProducer("ContadorIA");
  doc.setCreator("ContadorIA");
  const f: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };

  const W = 595.28; // A4
  const H = 841.89;
  const M = 40;
  const R = W - M;
  const BOTTOM = 64; // reservado para el pie
  const banner = mode === "PRODUCCION" ? null : PDF_BANNER[mode];

  const pages: PDFPage[] = [];
  /** Página nueva con la franja (si es prueba) y un encabezado corto en las siguientes. Devuelve el y de arranque. */
  const newPage = (): { page: PDFPage; y: number } => {
    const page = doc.addPage([W, H]);
    let y = H;
    if (banner) {
      page.drawRectangle({ x: 0, y: H - 30, width: W, height: 30, color: WARN_BG });
      textCenter(page, banner, W / 2, H - 20, f.bold, 12, WARN_INK);
      y = H - 30;
    }
    pages.push(page);
    if (pages.length > 1) {
      y -= 26;
      text(page, `${title} C  ${numberText}`, M, y, f.bold, 11);
      textRight(page, `${invoice.taxpayer.name} · ${formatDateAR(invoice.issueDate)}`, R, y, f.regular, 9, MUTED);
      y -= 14;
    }
    return { page, y };
  };

  let { page, y } = newPage();

  // ── Encabezado: emisor | letra C | tipo, número y fecha ─────────────────────────────────────────────────────
  const headTop = y - 18;
  const headH = 96;
  page.drawRectangle({ x: M, y: headTop - headH, width: R - M, height: headH, borderColor: LINE, borderWidth: 1 });
  const mid = W / 2;
  // Letra
  const box = 50;
  page.drawLine({ start: { x: mid, y: headTop }, end: { x: mid, y: headTop - headH }, color: LINE, thickness: 1 });
  page.drawRectangle({ x: mid - box / 2, y: headTop - box, width: box, height: box, color: rgb(1, 1, 1), borderColor: INK, borderWidth: 1.5 });
  textCenter(page, "C", mid, headTop - 36, f.bold, 32);
  const codeLabel = `COD. ${code}`;
  const codeW = f.regular.widthOfTextAtSize(codeLabel, 7) + 8;
  page.drawRectangle({ x: mid - codeW / 2, y: headTop - box - 14, width: codeW, height: 11, color: rgb(1, 1, 1) });
  textCenter(page, codeLabel, mid, headTop - box - 11, f.regular, 7, MUTED);
  // Emisor (nombre grande)
  const leftW = mid - box / 2 - M - 20;
  let yh = headTop - 24;
  for (const line of wrap(invoice.taxpayer.name, f.bold, 15, leftW).slice(0, 2)) {
    text(page, line, M + 12, yh, f.bold, 15);
    yh -= 18;
  }
  text(page, "Responsable Monotributo", M + 12, yh, f.regular, 9, MUTED);
  // Tipo, número y fecha
  const rx = mid + box / 2 + 14;
  text(page, title, rx, headTop - 24, f.bold, 15);
  text(page, "N.º", rx, headTop - 46, f.regular, 9, MUTED);
  text(page, numberText, rx + 18, headTop - 46, f.bold, 14);
  text(page, "Fecha de emisión", rx, headTop - 68, f.regular, 9, MUTED);
  text(page, formatDateAR(invoice.issueDate), rx, headTop - 84, f.bold, 14);
  y = headTop - headH - 16;

  // ── Emisor y receptor ───────────────────────────────────────────────────────────────────────────────────────
  const colW = (R - M - 12) / 2;
  const block = (x: number, label: string, lines: string[]) => {
    const wrapped = lines.map((l, i) => ({ bold: i === 0, rows: wrap(l, i === 0 ? f.bold : f.regular, i === 0 ? 11 : 9.5, colW - 20) }));
    const h = 26 + wrapped.reduce((n, w) => n + w.rows.length * (w.bold ? 14 : 12.5), 0) + 6;
    return { h, draw: (top: number, height: number) => {
      page.drawRectangle({ x, y: top - height, width: colW, height, color: SOFT });
      text(page, label, x + 10, top - 16, f.bold, 8, MUTED);
      let yy = top - 32;
      for (const w of wrapped) for (const row of w.rows) {
        text(page, row, x + 10, yy, w.bold ? f.bold : f.regular, w.bold ? 11 : 9.5);
        yy -= w.bold ? 14 : 12.5;
      }
    } };
  };
  const emitter = block(M, "EMISOR", [
    invoice.taxpayer.name,
    `CUIT ${formatCuit(invoice.taxpayer.cuit)}`,
    "Condición frente al IVA: Responsable Monotributo",
    `Actividad: ${invoice.taxpayer.activity}`,
    `Inicio de actividades: ${invoice.taxpayer.startDate ? formatDateAR(invoice.taxpayer.startDate) : "sin informar"}`,
  ]);
  const receiver = block(M + colW + 12, "RECEPTOR", recipientLines(invoice));
  const blockH = Math.max(emitter.h, receiver.h);
  emitter.draw(y, blockH);
  receiver.draw(y, blockH);
  y -= blockH + 12;

  // Período, comprobante asociado y motivo (solo si existen)
  const extras: [string, string][] = [];
  if (invoice.serviceFrom && invoice.serviceTo) extras.push(["Período facturado", `del ${formatDateAR(invoice.serviceFrom)} al ${formatDateAR(invoice.serviceTo)}`]);
  if (invoice.associatedText) extras.push(["Comprobante asociado", invoice.associatedText]);
  if (invoice.creditReason) extras.push(["Motivo", invoice.creditReason]);
  for (const [label, value] of extras) {
    text(page, label, M, y, f.bold, 9.5);
    for (const [i, line] of wrap(value, f.regular, 9.5, R - M - 130).slice(0, 4).entries()) text(page, line, M + 130, y - i * 12.5, f.regular, 9.5);
    y -= Math.min(4, wrap(value, f.regular, 9.5, R - M - 130).length) * 12.5 + 4;
  }
  if (extras.length) y -= 6;

  // ── Conceptos ──────────────────────────────────────────────────────────────────────────────────────────────
  const cSub = R - 8;
  const cPrice = R - 100;
  const cQty = R - 196;
  const descW = cQty - 50 - (M + 8);
  const tableHeader = () => {
    page.drawRectangle({ x: M, y: y - 8, width: R - M, height: 22, color: INK });
    text(page, "Concepto", M + 8, y, f.bold, 9, rgb(1, 1, 1));
    textRight(page, "Cantidad", cQty, y, f.bold, 9, rgb(1, 1, 1));
    textRight(page, "Precio unitario", cPrice, y, f.bold, 9, rgb(1, 1, 1));
    textRight(page, "Subtotal", cSub, y, f.bold, 9, rgb(1, 1, 1));
    y -= 26;
  };
  y -= 6;
  tableHeader();
  const lineH = 13;
  invoice.items.forEach((item, idx) => {
    const lines = wrap(item.description, f.regular, 10, descW);
    let start = 0;
    while (start < lines.length) {
      // Cuántas líneas de este concepto entran en la página (un concepto larguísimo sigue en la siguiente).
      const room = Math.max(1, Math.floor((y - BOTTOM - 20) / lineH));
      if (room < 2 && start === 0 && lines.length > 1) {
        textRight(page, "Continúa en la página siguiente", R, BOTTOM + 6, f.regular, 8, MUTED);
        ({ page, y } = newPage());
        y -= 10;
        tableHeader();
        continue;
      }
      const chunk = lines.slice(start, start + room);
      chunk.forEach((l, i) => text(page, l, M + 8, y - i * lineH, f.regular, 10));
      if (start === 0) {
        textRight(page, formatQuantity(item.quantityMilli), cQty, y, f.regular, 10);
        textRight(page, formatARS(item.unitPriceCents), cPrice, y, f.regular, 10);
        textRight(page, formatARS(item.subtotalCents), cSub, y, f.bold, 10);
      }
      y -= chunk.length * lineH;
      start += chunk.length;
      if (start < lines.length) {
        textRight(page, "Continúa en la página siguiente", R, BOTTOM + 6, f.regular, 8, MUTED);
        ({ page, y } = newPage());
        y -= 10;
        tableHeader();
      }
    }
    page.drawLine({ start: { x: M, y: y + 4 }, end: { x: R, y: y + 4 }, thickness: 0.5, color: LINE });
    y -= 10;
    // Antes del próximo concepto, si no queda lugar para al menos una línea, página nueva.
    if (idx < invoice.items.length - 1 && y - lineH < BOTTOM + 20) {
      textRight(page, "Continúa en la página siguiente", R, BOTTOM + 6, f.regular, 8, MUTED);
      ({ page, y } = newPage());
      y -= 10;
      tableHeader();
    }
  });

  // ── Total y autorización ───────────────────────────────────────────────────────────────────────────────────
  const QR = 92;
  const authH = mode === "PRODUCCION" ? QR + 20 : 58;
  const needed = 54 + 14 + authH;
  if (y - needed < BOTTOM) ({ page, y } = newPage());
  y -= 4;
  const totW = 230;
  page.drawRectangle({ x: R - totW, y: y - 40, width: totW, height: 46, color: SOFT, borderColor: INK, borderWidth: 1 });
  text(page, credit ? "TOTAL ANULADO" : "TOTAL", R - totW + 12, y - 22, f.bold, 11);
  textRight(page, formatARS(invoice.amountCents), R - 12, y - 24, f.bold, 18);
  y -= 58;

  const authTop = y;
  if (mode === "SIMULACION") {
    page.drawRectangle({ x: M, y: authTop - authH, width: R - M, height: authH, borderColor: LINE, borderWidth: 1 });
    text(page, "Sin CAE", M + 12, authTop - 22, f.bold, 12);
    text(page, "Simulación generada por ContadorIA en modo DEMO: no se informó a ARCA y no sirve como comprobante.", M + 12, authTop - 40, f.regular, 9, MUTED);
  } else {
    const caeText = invoice.cae ?? "-";
    const dueText = invoice.caeDueDate ? formatDateAR(invoice.caeDueDate) : "-";
    const left = mode === "PRODUCCION" ? M + QR + 20 : M + 12;
    page.drawRectangle({ x: M, y: authTop - authH, width: R - M, height: authH, borderColor: LINE, borderWidth: 1 });
    if (mode === "PRODUCCION") {
      // QR de ARCA (RG 4892): al escanearlo abre la consulta del comprobante en el portal de ARCA.
      const qrUrl = arcaQrUrl(invoice);
      if (qrUrl) {
        const matrix = qrMatrix(qrUrl);
        const quiet = 2;
        const cell = QR / (matrix.length + quiet * 2);
        const x0 = M + 8;
        const top = authTop - 10;
        matrix.forEach((row, r) =>
          row.forEach((dark, c) => {
            if (dark) page.drawRectangle({ x: x0 + (c + quiet) * cell, y: top - (r + quiet + 1) * cell, width: cell, height: cell, color: rgb(0, 0, 0) });
          }),
        );
      }
    }
    const top = authTop - 22;
    text(page, "CAE", left, top, f.regular, 9, MUTED);
    text(page, caeText, left, top - 18, f.bold, 15);
    text(page, "Vencimiento del CAE", left + 190, top, f.regular, 9, MUTED);
    text(page, dueText, left + 190, top - 18, f.bold, 15);
    if (mode === "PRODUCCION") {
      text(page, "Comprobante autorizado por ARCA.", left, top - 42, f.bold, 10);
      text(page, "Escaneá el código para consultarlo en el portal de ARCA.", left, top - 56, f.regular, 9, MUTED);
    } else {
      text(page, "CAE de prueba del ambiente de homologación de ARCA. No se consulta en el portal de ARCA y no tiene QR.", left, top - 34, f.regular, 8.5, WARN_INK);
    }
  }

  // ── Pie: una sola línea, sin repetir avisos ──────────────────────────────────────────────────────────────────
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: BOTTOM - 14 }, end: { x: R, y: BOTTOM - 14 }, thickness: 0.5, color: LINE });
    text(p, `${kindName} ${numberText} · ${invoice.taxpayer.name}`, M, BOTTOM - 28, f.regular, 8, MUTED);
    textRight(p, `Página ${i + 1} de ${pages.length}`, R, BOTTOM - 28, f.regular, 8, MUTED);
    text(p, `Generado con ContadorIA${invoice.issuedAt ? ` · emitido el ${formatDateTimeAR(invoice.issuedAt)}` : ""}`, M, BOTTOM - 40, f.regular, 7.5, MUTED);
  });

  return doc.save();
}

/** Nombre del archivo: dice si es prueba, para que no se confunda al reenviarlo. */
export function invoicePdfFileName(inv: Pick<PdfInvoice, "status" | "cae" | "arcaEnv" | "invoiceType" | "pointOfSale" | "number">): string {
  const base = isCreditNote(inv) ? "nota-de-credito" : "factura";
  const mode = pdfMode(inv);
  const tag = mode === "PRODUCCION" ? "" : mode === "HOMOLOGACION" ? "-homologacion" : "-demo";
  return `${base}${tag}-C-${String(inv.pointOfSale ?? 1).padStart(5, "0")}-${String(inv.number ?? 0).padStart(8, "0")}.pdf`;
}
