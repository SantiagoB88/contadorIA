import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { CHANNEL_LABEL, SR_STATUS_LABEL } from "@/lib/constants";
import { formatDateTimeAR } from "@/lib/dates";
import { requestCode } from "@/lib/request-code";
import { listInbox } from "@/modules/requests/service";
import { PriorityBadge, RequestStatusBadge, topicLabel } from "@/components/requests/RequestViews";
import { Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata = { title: "Bandeja de solicitudes · ContadorIA" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const STATUS_FILTERS = [
  { key: "activas", label: "Sin resolver" },
  ...Object.entries(SR_STATUS_LABEL).map(([key, label]) => ({ key, label })),
  { key: "todas", label: "Todas" },
];

const ASSIGNED_FILTERS = [
  { key: "todas", label: "Todas" },
  { key: "mias", label: "Asignadas a mí" },
  { key: "sin", label: "Sin asignar" },
];

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium ${
        active ? "bg-brand-600 text-white" : "bg-white text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50"
      }`}
    >
      {children}
    </Link>
  );
}

export default async function InboxPage({ searchParams }: { searchParams: SearchParams }) {
  const admin = await requireAdmin();
  const sp = await searchParams;
  const status = STATUS_FILTERS.some((s) => s.key === first(sp.estado)) ? first(sp.estado)! : "activas";
  const assigned = ASSIGNED_FILTERS.some((a) => a.key === first(sp.asignado)) ? first(sp.asignado)! : "todas";

  const q = (first(sp.q) ?? "").trim().slice(0, 80);
  const requestedPage = Number.parseInt(first(sp.pagina) ?? "1", 10) || 1;

  const { rows, counts, total, page, pages } = await listInbox(admin, { status, assigned, q, page: requestedPage });
  const href = (over: { estado?: string; asignado?: string; pagina?: number }) => {
    const params = new URLSearchParams({ estado: over.estado ?? status, asignado: over.asignado ?? assigned });
    if (q) params.set("q", q);
    if (over.pagina && over.pagina > 1) params.set("pagina", String(over.pagina));
    return `/admin/solicitudes?${params.toString()}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Bandeja de solicitudes"
        subtitle={`${counts.active} sin resolver · ${counts.fresh} nuevas · ${counts.unassigned} sin asignar · ${counts.mine} asignadas a vos`}
      />

      <div className="space-y-3">
        {/* Búsqueda por GET: queda en la dirección y se combina con los filtros (no es una Server Action). */}
        <form method="get" action="/admin/solicitudes" role="search" className="flex flex-wrap gap-2">
          <input type="hidden" name="estado" value={status} />
          <input type="hidden" name="asignado" value={assigned} />
          <label htmlFor="buscar-solicitud" className="sr-only">
            Buscar solicitudes
          </label>
          <input
            id="buscar-solicitud"
            name="q"
            type="search"
            defaultValue={q}
            maxLength={80}
            placeholder="Buscar por número (S-…), CUIT, contribuyente o asunto"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm sm:max-w-md"
          />
          <button type="submit" className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">
            Buscar
          </button>
          {q && (
            <Link href={`/admin/solicitudes?estado=${status}&asignado=${assigned}`} className="self-center text-sm font-medium text-brand-700 hover:underline">
              Limpiar
            </Link>
          )}
        </form>
        <nav aria-label="Filtrar por estado" className="flex flex-wrap gap-2">
          {STATUS_FILTERS.map((s) => (
            <Chip key={s.key} href={href({ estado: s.key })} active={status === s.key}>
              {s.label}
            </Chip>
          ))}
        </nav>
        <nav aria-label="Filtrar por asignación" className="flex flex-wrap gap-2">
          {ASSIGNED_FILTERS.map((a) => (
            <Chip key={a.key} href={href({ asignado: a.key })} active={assigned === a.key}>
              {a.label}
              {a.key === "mias" && ` (${counts.mine})`}
              {a.key === "sin" && ` (${counts.unassigned})`}
            </Chip>
          ))}
        </nav>
      </div>

      {rows.length === 0 ? (
        <EmptyState title={q ? `No hay solicitudes que coincidan con “${q}” en este filtro` : "No hay solicitudes con este filtro"} />
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-slate-100 sm:hidden">
            {rows.map((r) => (
              <li key={r.id}>
                <Link href={`/admin/solicitudes/${r.id}`} className="block space-y-1 px-4 py-3 text-sm hover:bg-slate-50">
                  <p className="font-medium text-navy">{r.subject}</p>
                  <p className="text-slate-600">
                    {requestCode(r.id)} · {r.taxpayer?.name ?? "Sin contribuyente"} · {topicLabel(r.topic)}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    <PriorityBadge priority={r.priority} />
                    <RequestStatusBadge status={r.status} />
                  </div>
                  <p className="text-xs text-slate-500">
                    {r.assignedTo?.name ?? "Sin asignar"} · {formatDateTimeAR(r.lastActivityAt)}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Asunto</th>
                  <th scope="col" className="px-4 py-3 font-medium">Contribuyente</th>
                  <th scope="col" className="px-4 py-3 font-medium">Estado</th>
                  <th scope="col" className="px-4 py-3 font-medium">Asignada a</th>
                  <th scope="col" className="px-4 py-3 font-medium">Última actividad</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id} className={r.status === "ABIERTA" ? "bg-sky-50/40" : ""}>
                    <td className="px-4 py-3">
                      <Link href={`/admin/solicitudes/${r.id}`} className="font-medium text-navy hover:text-brand-700 hover:underline">
                        {r.subject}
                      </Link>
                      <p className="text-xs text-slate-500">
                        {requestCode(r.id)} · {topicLabel(r.topic)} · de {r.createdBy.name} · canal {CHANNEL_LABEL[r.channel] ?? r.channel}
                      </p>
                    </td>
                    <td className="px-4 py-3">{r.taxpayer?.name ?? <span className="text-slate-500">Sin contribuyente</span>}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        <PriorityBadge priority={r.priority} />
                        <RequestStatusBadge status={r.status} />
                      </div>
                    </td>
                    <td className="px-4 py-3">{r.assignedTo?.name ?? <span className="text-slate-500">Sin asignar</span>}</td>
                    <td className="tabular whitespace-nowrap px-4 py-3 text-slate-600">{formatDateTimeAR(r.lastActivityAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {total > 0 && (
        <nav aria-label="Páginas" className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
          <span>
            {total === 1 ? "1 solicitud" : `${total} solicitudes`}
            {pages > 1 && ` · página ${page} de ${pages}`}
          </span>
          {pages > 1 && (
            <span className="flex gap-2">
              {page > 1 && (
                <Link href={href({ pagina: page - 1 })} className="rounded-lg px-3 py-1.5 font-medium text-brand-700 ring-1 ring-slate-300 hover:bg-slate-50">
                  ← Anteriores
                </Link>
              )}
              {page < pages && (
                <Link href={href({ pagina: page + 1 })} className="rounded-lg px-3 py-1.5 font-medium text-brand-700 ring-1 ring-slate-300 hover:bg-slate-50">
                  Siguientes →
                </Link>
              )}
            </span>
          )}
        </nav>
      )}
    </div>
  );
}
