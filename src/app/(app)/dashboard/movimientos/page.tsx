import { requireModule } from "@/lib/plan-guard";
import { signedInvoiceCents } from "@/modules/billing/kinds";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { COUNTED_INVOICE_STATUSES, ROLES, SOURCE_LABEL, STATUS_LABEL } from "@/lib/constants";
import { formatARS } from "@/lib/money";
import { formatDateAR, isValidYmd, todayAR } from "@/lib/dates";
import { getAccessibleTaxpayers, getAuthorizedTaxpayer } from "@/modules/taxpayers/access";
import { getInvoices, periodRanges, rangeCoverage } from "@/modules/dashboard/metrics";
import { TaxpayerPicker } from "@/components/dashboard/TaxpayerPicker";
import { Badge, Card, EmptyState, Notice, PageHeader, inputClass, labelClass } from "@/components/ui";

export const metadata = { title: "Mis ingresos · ContadorIA" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function MovimientosPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser();
  // El estudio ve esta pantalla "como el cliente": sin el "Mis".
  const pageTitle = user.role === ROLES.ADMIN ? "Ingresos" : "Mis ingresos";
  await requireModule(user, "MOVIMIENTOS");
  const sp = await searchParams;
  const taxpayers = await getAccessibleTaxpayers(user);

  if (taxpayers.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title={pageTitle} />
        <EmptyState title="Todavía no tenés contribuyentes habilitados" />
      </div>
    );
  }

  const taxpayer = await getAuthorizedTaxpayer(user, first(sp.c) ?? taxpayers[0].id);
  if (!taxpayer) {
    return (
      <div className="space-y-6">
        <PageHeader title={pageTitle} />
        <Notice tone="danger" title="No tenés acceso a este contribuyente">
          <Link href="/dashboard/movimientos" className="font-medium underline">
            Ver mis movimientos
          </Link>
        </Notice>
      </div>
    );
  }

  // Por defecto: últimos 12 meses. Fechas inválidas vuelven al valor por defecto.
  const defaults = periodRanges(todayAR()).movil12;
  let from = first(sp.desde) ?? "";
  let to = first(sp.hasta) ?? "";
  const invalidRange = (from !== "" && !isValidYmd(from)) || (to !== "" && !isValidYmd(to));
  if (!isValidYmd(from)) from = defaults.from;
  if (!isValidYmd(to)) to = defaults.to;
  const swapped = from > to;
  if (swapped) [from, to] = [to, from];

  const [invoices, coverage] = await Promise.all([getInvoices(taxpayer.id, from, to), rangeCoverage(taxpayer, from, to)]);
  const counted = invoices.filter((i) => COUNTED_INVOICE_STATUSES.includes(i.status));
  const total = counted.reduce((acc, i) => acc + signedInvoiceCents(i), 0n);

  return (
    <div className="space-y-6">
      <PageHeader title={pageTitle} subtitle={`${taxpayer.name} · ${formatDateAR(from)} al ${formatDateAR(to)}`}>
        <TaxpayerPicker
          action="/dashboard/movimientos"
          taxpayers={taxpayers.map((t) => ({ id: t.id, label: t.name }))}
          selectedId={taxpayer.id}
        />
      </PageHeader>

      <Card>
        <form method="get" action="/dashboard/movimientos" className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <input type="hidden" name="c" value={taxpayer.id} />
          <div>
            <label htmlFor="desde" className={labelClass}>
              Desde
            </label>
            <input id="desde" name="desde" type="date" defaultValue={from} className={inputClass} />
          </div>
          <div>
            <label htmlFor="hasta" className={labelClass}>
              Hasta
            </label>
            <input id="hasta" name="hasta" type="date" defaultValue={to} className={inputClass} />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white hover:bg-brand-700"
          >
            Filtrar
          </button>
        </form>
        {(invalidRange || swapped) && (
          <p className="mt-3 text-sm text-amber-800">
            {invalidRange ? "Alguna fecha no era válida y se usó el rango por defecto." : "Las fechas estaban invertidas y se ordenaron."}
          </p>
        )}
      </Card>

      {coverage !== "COMPLETA" && (
        <Notice tone="warning" title="Información incompleta para este rango">
          {coverage === "SIN_DATOS"
            ? "No hay información de facturación para estas fechas: el total no representa la facturación real."
            : "Falta información de una parte del rango: el total puede ser menor que la facturación real."}
        </Notice>
      )}

      {invoices.length === 0 ? (
        <EmptyState title="No hay comprobantes en este rango">
          Probá con otras fechas. Si esperabas ver movimientos, consultá al estudio si ya están cargados.
        </EmptyState>
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-slate-100 sm:hidden">
            {invoices.map((inv) => {
              const isCounted = COUNTED_INVOICE_STATUSES.includes(inv.status);
              return (
                <li key={inv.id} className={`space-y-1 px-4 py-3 text-sm ${isCounted ? "" : "text-slate-500"}`}>
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 font-medium">{inv.recipientName}</p>
                    <p className={`tabular shrink-0 font-semibold ${isCounted ? "" : "line-through"}`}>{formatARS(signedInvoiceCents(inv))}</p>
                  </div>
                  <p className="text-slate-600">{inv.description}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="tabular">{formatDateAR(inv.issueDate)}</span>
                    <Badge tone={isCounted ? "success" : "neutral"}>{STATUS_LABEL[inv.status] ?? inv.status}</Badge>
                    <span>{SOURCE_LABEL[inv.source] ?? inv.source}</span>
                  </div>
                </li>
              );
            })}
            <li className="flex items-center justify-between gap-3 bg-slate-50 px-4 py-3 text-sm">
              <span className="font-medium">
                Total computable ({counted.length} {counted.length === 1 ? "comprobante" : "comprobantes"})
              </span>
              <span className="tabular font-semibold">{formatARS(total)}</span>
            </li>
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Fecha</th>
                  <th scope="col" className="px-4 py-3 font-medium">Receptor</th>
                  <th scope="col" className="px-4 py-3 font-medium">Concepto</th>
                  <th scope="col" className="px-4 py-3 font-medium">Estado</th>
                  <th scope="col" className="px-4 py-3 font-medium">Origen</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Importe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((inv) => {
                  const isCounted = COUNTED_INVOICE_STATUSES.includes(inv.status);
                  return (
                    <tr key={inv.id} className={isCounted ? "" : "text-slate-500"}>
                      <td className="tabular whitespace-nowrap px-4 py-3">{formatDateAR(inv.issueDate)}</td>
                      <td className="px-4 py-3">{inv.recipientName}</td>
                      <td className="px-4 py-3">{inv.description}</td>
                      <td className="px-4 py-3">
                        <Badge tone={isCounted ? "success" : "neutral"}>{STATUS_LABEL[inv.status] ?? inv.status}</Badge>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{SOURCE_LABEL[inv.source] ?? inv.source}</td>
                      <td className={`tabular whitespace-nowrap px-4 py-3 text-right ${isCounted ? "" : "line-through"}`}>
                        {formatARS(signedInvoiceCents(inv))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-slate-200 bg-slate-50">
                <tr>
                  <td colSpan={5} className="px-4 py-3 font-medium">
                    Total computable ({counted.length} {counted.length === 1 ? "comprobante" : "comprobantes"})
                  </td>
                  <td className="tabular whitespace-nowrap px-4 py-3 text-right font-semibold">{formatARS(total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
            Este total es el mismo que muestra el tablero para estas fechas: suman los comprobantes verificados y, solo en
            la demo, las facturas emitidas en simulación. Los borradores y rechazados se muestran tachados y no suman.
          </p>
        </Card>
      )}
    </div>
  );
}
