import { requireModule } from "@/lib/plan-guard";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { APP_MODE, DOC_TYPE_LABEL, INVOICE_SOURCE, INVOICE_STATUS, TAX_CONDITION_LABEL } from "@/lib/constants";
import { formatCuit } from "@/lib/cuit";
import { formatDateAR, formatDateTimeAR } from "@/lib/dates";
import { formatARS, formatQuantity } from "@/lib/money";
import { creditNoteProblem, formatInvoiceNumber, getAuthorizedInvoice, getCreditNoteFor } from "@/modules/billing/service";
import { invoiceKindLabel, isCreditNote } from "@/modules/billing/kinds";
import { prisma } from "@/lib/db";
import { InvoiceStatusBadge } from "@/components/billing/InvoiceStatusBadge";
import { CreditNotePanel, DeleteDraftButton, DuplicateButton, EmitPanel, VerifyArcaButton } from "@/components/billing/InvoiceActions";
import { Card, Notice, PageHeader } from "@/components/ui";
import { BILLING_MODE_NOTICE, arcaMinDate, billingModeFor } from "@/modules/billing/mode";

export const metadata = { title: "Factura · ContadorIA" };

export default async function FacturaPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireModule(user, "FACTURACION");
  const { id } = await params;
  const invoice = await getAuthorizedInvoice(user, id);
  // Mismo 404 si no existe o si es de otro contribuyente: no se revela nada.
  if (!invoice || invoice.source !== INVOICE_SOURCE.FACTURADOR) notFound();

  const isDraft = invoice.status === INVOICE_STATUS.BORRADOR;
  const creditNote = isCreditNote(invoice);
  const kind = invoiceKindLabel(invoice);
  // Nota de crédito ↔ factura: se muestran enlazadas.
  const [original, credit] = await Promise.all([
    creditNote && invoice.creditForId ? prisma.invoice.findFirst({ where: { id: invoice.creditForId, studyId: invoice.studyId } }) : null,
    creditNote ? null : getCreditNoteFor(invoice.id),
  ]);
  const creditDone = !!credit && ([INVOICE_STATUS.SIMULADO, INVOICE_STATUS.AUTORIZADO] as string[]).includes(credit.status);
  const canCredit = !creditNote && !creditDone && creditNoteProblem(invoice) === null;
  const billing = billingModeFor(invoice.taxpayer.cuit);
  const arcaMin = isDraft && !creditNote ? await arcaMinDate(invoice.taxpayerId, invoice.taxpayer.cuit) : null;
  const dateTooEarly = !!arcaMin && invoice.issueDate < arcaMin.date;
  const number = formatInvoiceNumber(invoice.invoiceType, invoice.pointOfSale, invoice.number);
  const docText =
    invoice.recipientDocType === "CUIT" && invoice.recipientDocNumber
      ? `CUIT ${formatCuit(invoice.recipientDocNumber)}`
      : invoice.recipientDocNumber
        ? `${DOC_TYPE_LABEL[invoice.recipientDocType ?? ""] ?? ""} ${invoice.recipientDocNumber}`
        : "Sin identificar";

  return (
    <div className="space-y-6">
      <div>
        <Link href={`/facturas?c=${invoice.taxpayerId}`} className="text-sm font-medium text-brand-700 hover:underline">
          ← Volver a facturación
        </Link>
      </div>

      <PageHeader
        title={isDraft ? (creditNote ? "Nota de crédito sin emitir" : "Revisá la factura") : `${creditNote ? "Nota de crédito" : "Factura"} ${number}`}
        subtitle={`Emisor: ${invoice.taxpayer.name} · CUIT ${formatCuit(invoice.taxpayer.cuit)}`}
      >
        <InvoiceStatusBadge status={invoice.status} />
      </PageHeader>

      {creditNote && original && (
        <Notice tone="info" title="Nota de crédito">
          Anula la factura{" "}
          <Link href={`/facturas/${original.id}`} className="font-medium text-brand-700 hover:underline">
            {formatInvoiceNumber(original.invoiceType, original.pointOfSale, original.number)}
          </Link>{" "}
          del {formatDateAR(original.issueDate)} por el total. Resta en los ingresos.
          {invoice.creditReason && <span className="mt-1 block">Motivo: {invoice.creditReason}</span>}
        </Notice>
      )}
      {creditDone && credit && (
        <Notice tone="warning" title="Factura anulada">
          Se anuló con la nota de crédito{" "}
          <Link href={`/facturas/${credit.id}`} className="font-medium text-brand-700 hover:underline">
            {formatInvoiceNumber(credit.invoiceType, credit.pointOfSale, credit.number)}
          </Link>{" "}
          del {formatDateAR(credit.issueDate)}.{credit.creditReason ? ` Motivo: ${credit.creditReason}` : ""}
        </Notice>
      )}
      {credit && !creditDone && credit.status !== INVOICE_STATUS.BORRADOR && credit.status !== INVOICE_STATUS.RECHAZADO && (
        <Notice tone="info" title="Nota de crédito en curso">
          Hay una nota de crédito para esta factura que todavía no terminó.{" "}
          <Link href={`/facturas/${credit.id}`} className="font-medium text-brand-700 hover:underline">
            Ver la nota de crédito
          </Link>
        </Notice>
      )}
      {invoice.status === INVOICE_STATUS.SIMULADO && (
        <Notice tone="warning" title="Emitida en simulación">
          {creditNote ? "Esta nota de crédito" : "Esta factura"} <strong>no tiene validez fiscal</strong>: no se envió a ARCA y no tiene CAE.{" "}
          {creditDone ? "Con la nota de crédito ya no suma en los indicadores de la demo." : `${creditNote ? "Resta" : "Suma"} solo en los indicadores de la demo.`}
        </Notice>
      )}
      {invoice.status === INVOICE_STATUS.RECHAZADO && (
        <Notice tone="danger" title="Emisión rechazada">
          {invoice.rejectionReason ?? "Sin detalle."} No suma en los totales.
        </Notice>
      )}
      {invoice.status === INVOICE_STATUS.AUTORIZADO && (
        <Notice tone={invoice.arcaEnv === "PRODUCCION" ? "info" : "warning"} title={invoice.arcaEnv === "PRODUCCION" ? "Autorizada por ARCA" : "Autorizada en homologación (prueba de ARCA)"}>
          CAE <strong>{invoice.cae}</strong> · vence el {invoice.caeDueDate ? formatDateAR(invoice.caeDueDate) : "—"} · punto de venta {invoice.pointOfSale} · número {invoice.number}.
          {invoice.arcaEnv !== "PRODUCCION"
            ? " Es una emisión de prueba en el ambiente de homologación: no tiene validez fiscal ni suma en tus ingresos."
            : isCreditNote(invoice)
              ? " Resta en tus ingresos."
              : " Suma en tus ingresos."}
          {invoice.arcaObservations && <span className="mt-1 block text-xs">Observaciones de ARCA: {invoice.arcaObservations}</span>}
        </Notice>
      )}
      {invoice.status === INVOICE_STATUS.PENDIENTE_VERIFICACION && (
        <Notice tone="warning" title="Pendiente de verificación con ARCA">
          Pedimos el CAE (número {invoice.number}) y ARCA no respondió a tiempo: pudo haber quedado autorizada. Antes de volver a
          emitirla hay que consultarla.
          <div className="mt-3">
            <VerifyArcaButton invoiceId={invoice.id} />
          </div>
        </Notice>
      )}
      {invoice.status === INVOICE_STATUS.EN_PROCESO && (
        <Notice tone="info" title="Emisión en proceso">
          Actualizá la página en unos segundos. Si queda trabada, se reconcilia sola al volver a intentar.
        </Notice>
      )}

      <Card>
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-slate-500">Tipo</dt>
            <dd className="font-medium text-navy">{kind}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Número</dt>
            <dd className="tabular font-medium text-navy">{isDraft ? "Se asigna al emitir" : number}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Fecha</dt>
            <dd className="tabular font-medium text-navy">{formatDateAR(invoice.issueDate)}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Emitida</dt>
            <dd className="font-medium text-navy">{invoice.issuedAt ? formatDateTimeAR(invoice.issuedAt) : "—"}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-slate-500">Receptor</dt>
            <dd className="font-medium text-navy">{invoice.recipientName}</dd>
            <dd className="text-slate-600">
              {docText} · {TAX_CONDITION_LABEL[invoice.recipientTaxCondition ?? ""] ?? "—"}
            </dd>
          </div>
        </dl>
      </Card>

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Concepto</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Cantidad</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Precio unitario</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Subtotal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {invoice.items.map((it) => (
                <tr key={it.id}>
                  <td className="px-4 py-3">{it.description}</td>
                  <td className="tabular px-4 py-3 text-right">{formatQuantity(it.quantityMilli)}</td>
                  <td className="tabular whitespace-nowrap px-4 py-3 text-right">{formatARS(it.unitPriceCents)}</td>
                  <td className="tabular whitespace-nowrap px-4 py-3 text-right">{formatARS(it.subtotalCents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-slate-200 bg-slate-50">
              <tr>
                <td colSpan={3} className="px-4 py-3 text-right font-medium">
                  Total
                </td>
                <td className="tabular whitespace-nowrap px-4 py-3 text-right text-lg font-semibold">
                  {formatARS(invoice.amountCents)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>

      {isDraft && creditNote && (
        <Card>
          <h2 className="font-semibold text-navy">Emitir la nota de crédito</h2>
          <p className="mt-1 mb-4 text-sm text-slate-600">
            {invoice.rejectionReason ? `El intento anterior fue rechazado: ${invoice.rejectionReason} ` : ""}
            Copia la factura que anula y no se edita.
          </p>
          {dateTooEarly && arcaMin && (
            <div className="mb-4">
              <Notice tone="danger" title="ARCA no va a aceptar esta fecha">
                La fecha del borrador ({formatDateAR(invoice.issueDate)}) es anterior a la de tu última factura autorizada (N°{" "}
                {arcaMin.number}, del {formatDateAR(arcaMin.date)}). Editá el borrador con una fecha desde el {formatDateAR(arcaMin.date)}.
              </Notice>
            </div>
          )}
          <EmitPanel invoiceId={invoice.id} idempotencyKey={randomUUID()} isDemo={false} />
        </Card>
      )}

      {isDraft && !creditNote && (
        <Card>
          <h2 className="font-semibold text-navy">Confirmar</h2>
          <p className={`mt-1 mb-4 text-sm ${billing.mode === "PRODUCCION" ? "rounded-lg bg-amber-50 px-3 py-2 text-amber-900" : "text-slate-600"}`}>
            {BILLING_MODE_NOTICE[billing.mode].confirm}
          </p>
          <EmitPanel invoiceId={invoice.id} idempotencyKey={randomUUID()} isDemo={APP_MODE === "DEMO"} mode={billing.mode} />
          <div className="mt-6 flex flex-wrap gap-3 border-t border-slate-100 pt-4">
            <Link
              href={`/facturas/${invoice.id}/editar`}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              Editar borrador
            </Link>
            <DeleteDraftButton invoiceId={invoice.id} />
          </div>
        </Card>
      )}

      {!isDraft && invoice.status !== INVOICE_STATUS.EN_PROCESO && (
        <div className="flex flex-wrap gap-3">
          {invoice.status === INVOICE_STATUS.AUTORIZADO && (
            <a
              href={`/facturas/${invoice.id}/pdf`}
              className="inline-flex items-center justify-center rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-700"
            >
              Descargar PDF{invoice.arcaEnv === "PRODUCCION" ? "" : " (homologación)"}
            </a>
          )}
          {invoice.status === INVOICE_STATUS.SIMULADO && (
            <a
              href={`/facturas/${invoice.id}/pdf`}
              className="inline-flex items-center justify-center rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-700"
            >
              Descargar PDF (sin validez fiscal)
            </a>
          )}
          {!creditNote && <DuplicateButton invoiceId={invoice.id} />}
        </div>
      )}

      {canCredit && (
        <CreditNotePanel invoiceId={invoice.id} idempotencyKey={randomUUID()} withArca={invoice.status === INVOICE_STATUS.AUTORIZADO} />
      )}
    </div>
  );
}
