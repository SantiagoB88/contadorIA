import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { REQUEST_STATUS, ROLES } from "@/lib/constants";
import { formatCuit } from "@/lib/cuit";
import { formatDateAR, formatDateTimeAR, monthKey, parseYmd } from "@/lib/dates";
import { getAccessibleTaxpayers, getAuthorizedTaxpayer } from "@/modules/taxpayers/access";
import { getDashboardData, monthOptions, resolveCutDate } from "@/modules/dashboard/metrics";
import { TaxpayerPicker } from "@/components/dashboard/TaxpayerPicker";
import { DebtCard, MarginCard, MonthlyChart, PeriodCard, UpcomingCard } from "@/components/dashboard/DashboardCards";
import { getDebtSummary } from "@/modules/fiscal/obligations";
import { listRequestsForUser } from "@/modules/requests/service";
import { RequestList } from "@/components/requests/RequestViews";
import { Badge, Card, EmptyState, Notice, PageHeader } from "@/components/ui";
import { StartDateForm } from "@/components/taxpayers/StartDateForm";

export const metadata = { title: "Inicio · ContadorIA" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function DashboardPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser();
  const sp = await searchParams;
  // El estudio empieza en "Hoy en el estudio"; el tablero de un cliente se abre desde ahí (con ?c=).
  if (user.role === ROLES.ADMIN && !first(sp.c)) redirect("/admin");
  const taxpayers = await getAccessibleTaxpayers(user);

  if (taxpayers.length === 0) {
    const pending =
      user.role === ROLES.CLIENTE
        ? await prisma.accessRequest.count({ where: { userId: user.id, status: REQUEST_STATUS.PENDIENTE } })
        : 0;
    return (
      <div className="space-y-6">
        <PageHeader title={`Hola, ${user.name.split(" ")[0]}`} />
        <EmptyState title="Todavía no tenés contribuyentes habilitados">
          {user.role === ROLES.ADMIN ? (
            "El estudio no tiene contribuyentes cargados."
          ) : pending > 0 ? (
            <p>
              Tenés {pending} {pending === 1 ? "solicitud pendiente" : "solicitudes pendientes"} de validación. Cuando el
              estudio la apruebe, vas a ver acá tu facturación y tu categoría.{" "}
              <Link href="/perfil" className="font-medium text-brand-700 hover:underline">
                Ver estado
              </Link>
            </p>
          ) : (
            <div className="space-y-4">
              <p>Asociá tu CUIT para que el estudio lo valide. Después vas a ver acá tu facturación y tu categoría.</p>
              <Link
                href="/perfil?pestana=cuit#asociar"
                className="inline-flex rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white hover:bg-brand-700"
              >
                Asociar mi CUIT
              </Link>
            </div>
          )}
        </EmptyState>
      </div>
    );
  }

  const requestedId = first(sp.c) ?? taxpayers[0].id;
  const taxpayer = await getAuthorizedTaxpayer(user, requestedId);

  if (!taxpayer) {
    // El control es en el servidor: una URL manipulada no muestra datos ajenos.
    return (
      <div className="space-y-6">
        <PageHeader title="Sin permiso" />
        <Notice tone="danger" title="No tenés acceso a este contribuyente">
          Si creés que es un error, pedile al estudio que revise tus accesos.{" "}
          <Link href="/dashboard" className="font-medium underline">
            Volver a mi inicio
          </Link>
        </Notice>
      </div>
    );
  }

  const cutDate = resolveCutDate(first(sp.mes));
  const { year, month } = parseYmd(cutDate);
  const [data, debt, requests] = await Promise.all([
    getDashboardData(taxpayer, cutDate),
    getDebtSummary(taxpayer.id),
    listRequestsForUser(user, { taxpayerId: taxpayer.id, view: "todas" }, 3),
  ]);
  const q = `c=${encodeURIComponent(taxpayer.id)}`;
  const isAdmin = user.role === ROLES.ADMIN;

  return (
    <div className="space-y-6">
      <PageHeader
        title={taxpayer.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>CUIT {formatCuit(taxpayer.cuit)}</span>
            <span>{taxpayer.activity}</span>
            <span>
              Monotributo · Cat. {data.category.code ?? "sin informar"}
              {data.category.code !== taxpayer.categoryCode && " (a la fecha de corte)"}
            </span>
          </span>
        }
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <TaxpayerPicker
            action="/dashboard"
            taxpayers={taxpayers.map((t) => ({ id: t.id, label: t.name }))}
            selectedId={taxpayer.id}
            months={monthOptions()}
            selectedMonth={monthKey(year, month)}
          />
          <Link
            href={`/facturas/nueva?c=${taxpayer.id}`}
            className="inline-flex items-center justify-center whitespace-nowrap rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white hover:bg-brand-700"
          >
            Nueva factura
          </Link>
        </div>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
        <Badge tone="brand">Fecha de corte {formatDateAR(data.cutDate)}</Badge>
        {data.coverage ? (
          <>
            <Badge tone={data.coverage.complete ? "success" : "warning"}>
              {data.coverage.complete ? "Datos completos" : "Datos parciales"}
            </Badge>
            <span>
              {data.coverage.source} · actualizado {formatDateTimeAR(data.coverage.updatedAt)}
            </span>
          </>
        ) : (
          <Badge tone="warning">Sin facturación registrada</Badge>
        )}
      </div>

      {taxpayer.startDate && first(sp.inicio) === "guardado" && (
        <Notice tone="info" title="Fecha de inicio guardada">
          Inicio de actividad: {formatDateAR(taxpayer.startDate)}. Si no es correcta, pedile al estudio que la corrija.
        </Notice>
      )}

      {!taxpayer.startDate && (
        <Notice tone="info" title="Falta la fecha de inicio de actividad">
          <p>
            No la pedimos al darte de alta. Hace falta para emitir facturas (va impresa en el comprobante) y para saber si
            ya tenés 12 meses de historial. La encontrás en tu constancia de inscripción de ARCA.
          </p>
          <div className="mt-3">
            <StartDateForm taxpayerId={taxpayer.id} compact />
          </div>
        </Notice>
      )}

      {!data.coverage && (
        <Notice tone="warning" title="No hay información de facturación todavía">
          Las facturas que emitas desde ContadorIA aparecen solas. Si facturás con otro sistema, el estudio incorpora esos
          comprobantes; mientras tanto, los totales dicen “No hay información disponible” en lugar de mostrar un cero.
        </Notice>
      )}
      {data.coverage && !data.coverage.complete && (
        <Notice tone="warning" title="Información parcial">
          Tenemos tu facturación desde el {formatDateAR(data.coverage.fromDate)}. Los períodos que empiezan antes se muestran
          como parciales o sin información.
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data.periods.map((p) => (
          <PeriodCard key={p.key} period={p} taxpayerId={taxpayer.id} coverage={data.coverage} />
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <MarginCard margin={data.margin} detailHref={`/dashboard/categoria?${q}&mes=${monthKey(year, month)}`} />
        </div>
        <div className="min-w-0 lg:col-span-3">
          <MonthlyChart bars={data.chart} />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <DebtCard debt={debt} href={`/dashboard/deudas?${q}`} />
        <UpcomingCard debt={debt} href={`/dashboard/deudas?${q}`} />
        <Card className="md:col-span-2 xl:col-span-1">
          <div className="flex items-start justify-between gap-2">
            <h2 className="font-semibold text-navy">Solicitudes recientes</h2>
            <Link
              href={isAdmin ? "/admin/solicitudes" : `/solicitudes/nueva?${q}`}
              className="text-sm font-medium text-brand-700 hover:underline"
            >
              {isAdmin ? "Bandeja" : "Nueva"}
            </Link>
          </div>
          <RequestList
            rows={requests}
            hrefBase={isAdmin ? "/admin/solicitudes" : "/solicitudes"}
            empty="No hay solicitudes para este contribuyente."
          />
          {!isAdmin && requests.length > 0 && (
            <Link href="/solicitudes?ver=todas" className="mt-2 inline-block text-sm font-medium text-brand-700 hover:underline">
              Ver todas →
            </Link>
          )}
        </Card>
      </div>

      <p className="text-xs text-slate-500">
        Moneda {data.currency} · Ambiente {data.environment} · Reglas {data.rulesVersion} · Suman los comprobantes
        verificados y, solo en la demo, las facturas emitidas en simulación. Borradores y rechazos no se cuentan.
      </p>
    </div>
  );
}
