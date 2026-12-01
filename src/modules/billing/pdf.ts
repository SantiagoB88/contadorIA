import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { invoiceKindLabel } from "./kinds";
import { DOC_TYPE_LABEL, TAX_CONDITION_LABEL } from "@/lib/constants";
import { formatCuit } from "@/lib/cuit";
import { formatDateAR, formatDateTimeAR } from "@/lib/dates";
import { formatARS, formatQuantity } from "@/lib/money";
import { formatInvoiceNumber } from "./service";
import { arcaQrUrl, qrMatrix } from "./arca-qr";

type PdfInvoice = {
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
  // Autorización de ARCA (si la tiene). En homologación sigue sin validez fiscal y se marca.
  status?: string;
  cae?: string | null;
  caeDueDate?: string | null;
  arcaEnv?: string | null;
  // Nota de crédito: la factura que anula ("Factura C 00001-00000005 del 01/12/2026") y el motivo.
  associatedText?: string | null;
  creditReason?: string | null;
};

const WATERMARK = "SIMULACIÓN SIN VALIDEZ FISCAL";
const GRAY = rgb(0.35, 0.38, 0.42);
const DARK = rgb(0.1, 0.13, 0.16);
const RED = rgb(0.75, 0.1, 0.1);

// Las fuentes estándar usan WinAnsi: se reemplazan caracteres fuera de ese juego para que no falle el PDF.
function safe(text: string): string {
  return text
    .replace(/[ -​ ]/g, " ") // espacios finos que usa Intl
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7E -ÿ]/g, "?");
}

/** Corta un texto en líneas que entran en el ancho dado. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = safe(text).split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= width) line = candidate;
    else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

function textRight(page: PDFPage, text: string, xRight: number, y: number, font: PDFFont, size: number, color = DARK) {
  const t = safe(text);
  page.drawText(t, { x: xRight - font.widthOfTextAtSize(t, size), y, size, font, color });
}

/** PDF de la factura. Simulación: marca de agua, sin CAE ni QR. Autorizada: CAE y QR de ARCA (en homologación, marcada). */
export async function buildInvoicePdf(invoice: PdfInvoice): Promise<Uint8Array> {
  const authorized = invoice.status === "AUTORIZADO" && !!invoice.cae;
  const production = authorized && invoice.arcaEnv === "PRODUCCION";
  const mark = production ? null : authorized ? "HOMOLOGACION - SIN VALIDEZ FISCAL" : WATERMARK;
  const doc = await PDFDocument.create();
  const numberText = formatInvoiceNumber(invoice.invoiceType, invoice.pointOfSale, invoice.number);
  const kind = invoiceKindLabel(invoice).replace(/ C$/, "");
  doc.setTitle(production ? `${kind} ${numberText}` : authorized ? `${kind} de homologación ${numberText}` : `${kind} de demostración ${numberText}`);
  doc.setProducer(production ? "ContadorIA" : authorized ? "ContadorIA (homologación de ARCA)" : "ContadorIA (modo DEMO)");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const width = 595.28; // A4
  const height = 841.89;
  const margin = 48;
  const right = width - margin;

  const pages: PDFPage[] = [];
  const newPage = () => {
    const p = doc.addPage([width, height]);
    // Marca de agua diagonal en cada página.
    if (mark) p.drawText(safe(mark), {
      x: 60,
      y: 190,
      size: 33,
      font: bold,
      color: rgb(0.85, 0.2, 0.2),
      opacity: 0.18,
      rotate: degrees(40),
    });
    // Franja superior.
    if (mark) {
      p.drawRectangle({ x: 0, y: height - 28, width, height: 28, color: rgb(0.99, 0.93, 0.8) });
      const banner = safe(
        authorized ? `${mark} · Autorizada en el ambiente de prueba de ARCA` : `${WATERMARK} · Documento de prueba generado en modo DEMO · Sin CAE`,
      );
      p.drawText(banner, { x: (width - regular.widthOfTextAtSize(banner, 9)) / 2, y: height - 18, size: 9, font: bold, color: RED });
    }
    pages.push(p);
    return p;
  };

  let page = newPage();
  let y = height - 70;

  // Encabezado
  page.drawText(safe(invoiceKindLabel(invoice).toUpperCase()), { x: margin, y, size: 20, font: bold, color: DARK });
  textRight(page, formatInvoiceNumber(invoice.invoiceType, invoice.pointOfSale, invoice.number), right, y + 4, bold, 13);
  y -= 18;
  page.drawText(
    safe(
      production
        ? "Comprobante autorizado por ARCA"
        : authorized
          ? "Homologación de ARCA - comprobante de prueba, sin validez fiscal"
          : "Comprobante de demostración - numeración interna, no fiscal",
    ),
    { x: margin, y, size: 9, font: regular, color: production ? DARK : RED },
  );
  textRight(page, `Fecha: ${formatDateAR(invoice.issueDate)}`, right, y, regular, 10);
  y -= 30;
  if (invoice.associatedText) {
    page.drawText(safe(`Comprobante asociado: ${invoice.associatedText}`), { x: margin, y: y + 12, size: 10, font: bold, color: DARK });
    if (invoice.creditReason) {
      for (const line of wrap(`Motivo: ${invoice.creditReason}`, regular, 9, right - margin).slice(0, 2)) {
        y -= 12;
        page.drawText(line, { x: margin, y: y + 12, size: 9, font: regular, color: GRAY });
      }
    }
    y -= 22;
  }

  // Emisor y receptor
  const col2 = margin + (right - margin) / 2 + 10;
  page.drawText("EMISOR", { x: margin, y, size: 8, font: bold, color: GRAY });
  page.drawText("RECEPTOR", { x: col2, y, size: 8, font: bold, color: GRAY });
  y -= 14;
  const doc2 =
    invoice.recipientDocType === "CUIT" && invoice.recipientDocNumber
      ? `CUIT ${formatCuit(invoice.recipientDocNumber)}`
      : invoice.recipientDocNumber
        ? `${DOC_TYPE_LABEL[invoice.recipientDocType ?? ""] ?? ""} ${invoice.recipientDocNumber}`
        : "Documento: sin identificar";
  const left = [
    invoice.taxpayer.name,
    `CUIT ${formatCuit(invoice.taxpayer.cuit)}`,
    "Responsable Monotributo",
    `Actividad: ${invoice.taxpayer.activity}`,
    `Inicio de actividades: ${invoice.taxpayer.startDate ? formatDateAR(invoice.taxpayer.startDate) : "sin informar"}`,
  ];
  const rightCol = [invoice.recipientName, doc2, TAX_CONDITION_LABEL[invoice.recipientTaxCondition ?? ""] ?? ""];
  const colWidth = (right - margin) / 2 - 10;
  let yl = y;
  left.forEach((t, i) =>
    wrap(t, i === 0 ? bold : regular, 10, colWidth).forEach((line) => {
      page.drawText(line, { x: margin, y: yl, size: 10, font: i === 0 ? bold : regular, color: DARK });
      yl -= 13;
    }),
  );
  let yr = y;
  rightCol.forEach((t, i) =>
    wrap(t, i === 0 ? bold : regular, 10, colWidth).forEach((line) => {
      page.drawText(line, { x: col2, y: yr, size: 10, font: i === 0 ? bold : regular, color: DARK });
      yr -= 13;
    }),
  );
  y = Math.min(yl, yr) - 16;

  // Tabla de conceptos
  const cols = { desc: margin, qty: right - 230, price: right - 120, sub: right };
  const header = () => {
    page.drawRectangle({ x: margin - 4, y: y - 5, width: right - margin + 8, height: 18, color: rgb(0.94, 0.95, 0.96) });
    page.drawText("Concepto", { x: cols.desc, y, size: 9, font: bold, color: GRAY });
    textRight(page, "Cantidad", cols.qty, y, bold, 9, GRAY);
    textRight(page, "Precio unitario", cols.price, y, bold, 9, GRAY);
    textRight(page, "Subtotal", cols.sub, y, bold, 9, GRAY);
    y -= 20;
  };
  header();

  for (const item of invoice.items) {
    const lines = wrap(item.description, regular, 10, cols.qty - cols.desc - 70);
    const needed = lines.length * 13 + 10;
    if (y - needed < 120) {
      page = newPage();
      y = height - 70;
      header();
    }
    lines.forEach((line, i) => page.drawText(line, { x: cols.desc, y: y - i * 13, size: 10, font: regular, color: DARK }));
    textRight(page, formatQuantity(item.quantityMilli), cols.qty, y, regular, 10);
    textRight(page, formatARS(item.unitPriceCents), cols.price, y, regular, 10);
    textRight(page, formatARS(item.subtotalCents), cols.sub, y, regular, 10);
    // Separador entre el renglón y el siguiente (debajo de los descendentes, arriba de las mayúsculas).
    const sepY = y - lines.length * 13 + 4;
    page.drawLine({ start: { x: margin - 4, y: sepY }, end: { x: right + 4, y: sepY }, thickness: 0.5, color: rgb(0.88, 0.89, 0.9) });
    y -= needed;
  }

  // Total
  y -= 10;
  page.drawText("TOTAL", { x: cols.price - 60, y, size: 12, font: bold, color: DARK });
  textRight(page, formatARS(invoice.amountCents), cols.sub, y, bold, 13);
  if (authorized) {
    y -= 26;
    page.drawText(safe(`CAE: ${invoice.cae}`), { x: margin, y, size: 11, font: bold, color: DARK });
    page.drawText(safe(`Vencimiento del CAE: ${invoice.caeDueDate ? formatDateAR(invoice.caeDueDate) : "-"}`), { x: col2, y, size: 11, font: regular, color: DARK });

    // Código QR de ARCA (RG 4892): al escanearlo abre la consulta del comprobante en ARCA.
    const qrUrl = arcaQrUrl(invoice);
    if (qrUrl) {
      const box = 96;
      if (y - box - 24 < 100) {
        page = newPage();
        y = height - 70;
      }
      const matrix = qrMatrix(qrUrl);
      const quiet = 4; // margen blanco que exige el estándar QR
      const cell = box / (matrix.length + quiet * 2);
      const x0 = margin;
      const top = y - 16;
      page.drawRectangle({ x: x0, y: top - box, width: box, height: box, color: rgb(1, 1, 1) });
      matrix.forEach((row, r) =>
        row.forEach((dark, c) => {
          if (dark) page.drawRectangle({ x: x0 + (c + quiet) * cell, y: top - (r + quiet + 1) * cell, width: cell, height: cell, color: rgb(0, 0, 0) });
        }),
      );
      const tx = x0 + box + 14;
      page.drawText(safe("Comprobante autorizado"), { x: tx, y: top - 30, size: 11, font: bold, color: DARK });
      page.drawText(safe("Escaneá el código para consultarlo en ARCA."), { x: tx, y: top - 45, size: 9, font: regular, color: GRAY });
      if (!production)
        page.drawText(safe("Homologación: ARCA no lo va a encontrar como comprobante real."), { x: tx, y: top - 59, size: 9, font: regular, color: RED });
      y = top - box - 8;
    }
  }

  // Pie en todas las páginas
  pages.forEach((p, i) => {
    const lines = authorized
      ? [
          production ? "Comprobante autorizado por ARCA (WSFEv1)." : "Autorizado en HOMOLOGACIÓN (ambiente de prueba de ARCA): no tiene validez fiscal.",
          production ? "" : "No sirve como comprobante para el receptor.",
        ]
      : [
      "Este documento fue generado por ContadorIA en modo DEMO. No fue informado a ARCA, no tiene CAE ni código QR",
      "y no tiene validez fiscal. No sirve como comprobante para el receptor.",
        ];
    lines.push(`Generado el ${formatDateTimeAR(invoice.issuedAt ?? new Date())} · Página ${i + 1} de ${pages.length}`);
    lines.forEach((t, j) => p.drawText(safe(t), { x: margin, y: 70 - j * 12, size: 8, font: j < 2 ? bold : regular, color: j < 2 ? RED : GRAY }));
  });

  return doc.save();
}
