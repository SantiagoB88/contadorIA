import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { ACCESS_STATUS, ROLES } from "@/lib/constants";
import { formatCuit } from "@/lib/cuit";
import { formatDateTimeAR, todayAR } from "@/lib/dates";
import { Badge, Card, PageHeader } from "@/components/ui";
import { AssociationForm, ChangePasswordForm, ProfileForm } from "@/components/access/AccessForms";
import { LinkCodeForm, UnlinkMyWhatsAppForm } from "@/components/bot/WhatsAppForms";
import { getUserLink } from "@/modules/bot/links";
import { maskPhone } from "@/lib/phone";
import { contactCard } from "@/lib/whatsapp-contact";
import { getSetup, HELP_REASONS, SETUP_STATUS_LABEL, type SetupStatus } from "@/modules/profile/setup";
import { HelpRequestForm } from "@/components/profile/HelpRequestForm";
import { DeleteFiscalKeyForm, SaveFiscalKeyForm } from "@/components/fiscal/FiscalKeyForms";
import { getVaultStatus } from "@/modules/fiscal/vault";

export const metadata = { title: "Mi perfil · ContadorIA" };

const SETUP_TONE: Record<SetupStatus, "success" | "warning" | "neutral" | "info"> = {
  LISTO: "success",
  PENDIENTE: "warning",
  OPCIONAL: "neutral",
  NO_DISPONIBLE: "info",
};

const REQUEST_BADGE = {
  PENDIENTE: { label: "Pendiente de validación", tone: "warning" },
  APROBADO: { label: "Aprobada", tone: "success" },
  RECHAZADO: { label: "Rechazada", tone: "danger" },
} as const;

// Pestañas (solo para clientes): cada una es una dirección propia (?pestana=), así los enlaces de la web, los correos y
// el bot llevan directo a la parte correcta y funciona sin JavaScript.
const TABS = [
  { key: "config", label: "Configuración" },
  { key: "datos", label: "Mis datos" },
  { key: "cuit", label: "Mis CUIT" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "fiscal", label: "Clave fiscal" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

export default async function PerfilPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const justLinked = sp.whatsapp === "vinculado";
  const whatsapp = await getUserLink(user.id);
  const isClient = user.role === ROLES.CLIENTE;
  const asked = typeof sp.pestana === "string" ? sp.pestana : "";
  const tab: TabKey = !isClient
    ? "datos"
    : TABS.some((t) => t.key === asked)
      ? (asked as TabKey)
      : sp.clave || user.mustChangePassword
        ? "datos"
        : justLinked
          ? "whatsapp"
          : "config";

  const [row, accesses, requests] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
    prisma.taxpayerAccess.findMany({
      where: { userId: user.id, status: ACCESS_STATUS.APROBADO, taxpayer: { studyId: user.studyId } },
      include: { taxpayer: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.accessRequest.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);

  const setup = isClient ? await getSetup(user) : null;
  const card = contactCard();
  const vaults =
    isClient && tab === "fiscal"
      ? await Promise.all(accesses.map(async (a) => ({ taxpayer: a.taxpayer, status: await getVaultStatus(user, a.taxpayer.id) })))
      : [];

  return (
    <div className="space-y-6">
      <PageHeader title="Mi perfil" subtitle={`${user.email} · ${user.studyName}`} />

      {isClient && (
        <nav aria-label="Secciones de Mi perfil" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <ul className="flex min-w-max gap-1 border-b border-slate-200">
            {TABS.map((t) => (
              <li key={t.key}>
                <Link
                  href={`/perfil?pestana=${t.key}`}
                  aria-current={tab === t.key ? "page" : undefined}
                  className={`-mb-px block border-b-2 px-3 py-2 text-sm font-medium ${
                    tab === t.key ? "border-brand-600 text-navy" : "border-transparent text-slate-600 hover:text-navy"
                  }`}
                >
                  {t.label}
                  {t.key === "config" && setup?.nextStep && <span className="ml-1 inline-block h-2 w-2 rounded-full bg-accent align-middle" aria-label="(tiene un paso pendiente)" />}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}

      {setup && tab === "config" && (
        <Card>
          <h2 id="configuracion" className="font-semibold text-navy">
            Tu configuración
          </h2>
          {setup.nextStep ? (
            <p className="mt-1 text-sm text-slate-700">
              <strong>Próximo paso:</strong> {setup.nextStep.label}. {setup.nextStep.detail}
            </p>
          ) : (
            <p className="mt-1 text-sm text-slate-700">No tenés pasos pendientes.</p>
          )}
          <ul className="mt-4 divide-y divide-slate-100 text-sm">
            {setup.items.map((item) => (
              <li key={item.key} className="flex flex-wrap items-start justify-between gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-navy">{item.label}</p>
                  <p className="text-slate-600">
                    {item.detail}{" "}
                    {item.href && item.status !== "LISTO" && (
                      <Link href={item.href} className="font-medium text-brand-700 hover:underline">
                        Ir
                      </Link>
                    )}
                  </p>
                </div>
                <Badge tone={SETUP_TONE[item.status]}>{SETUP_STATUS_LABEL[item.status]}</Badge>
              </li>
            ))}
          </ul>
          <div className="mt-4 border-t border-slate-100 pt-4">
            <h3 id="ayuda" className="text-sm font-semibold text-slate-800">
              Necesito ayuda
            </h3>
            {setup.help ? (
              <p className="mt-1 text-sm text-slate-700">
                Recibimos tu pedido de ayuda (S-{setup.help.id.slice(-6).toUpperCase()}) del{" "}
                {formatDateTimeAR(setup.help.createdAt)}. El estudio te va a contactar; no podemos asegurarte un horario.{" "}
                <Link href={`/solicitudes/${setup.help.id}`} className="font-medium text-brand-700 hover:underline">
                  Ver el pedido
                </Link>
              </p>
            ) : (
              <>
                <p className="mt-1 mb-3 text-sm text-slate-600">
                  Si te trabaste, pedí que el estudio te llame para acompañarte. No escribas contraseñas ni tu clave fiscal.
                </p>
                <HelpRequestForm reasons={HELP_REASONS} />
              </>
            )}
          </div>
        </Card>
      )}

      {isClient && tab === "cuit" && (
        <Card>
          <h2 className="font-semibold text-navy">Mis contribuyentes</h2>
          {accesses.length === 0 ? (
            <p className="mt-2 text-sm text-slate-600">
              Todavía no tenés contribuyentes habilitados. Asociá tu CUIT abajo.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {accesses.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-medium text-navy">{a.taxpayer.name}</span>{" "}
                    <span className="text-slate-500">· CUIT {formatCuit(a.taxpayer.cuit)}</span>
                  </span>
                  <Link href={`/dashboard?c=${a.taxpayer.id}`} className="font-medium text-brand-700 hover:underline">
                    Ver tablero
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {requests.length > 0 && (
            <>
              <h3 className="mt-6 text-sm font-semibold text-slate-800">Solicitudes</h3>
              <ul className="mt-2 divide-y divide-slate-100 text-sm">
                {requests.map((r) => {
                  const badge = REQUEST_BADGE[r.status as keyof typeof REQUEST_BADGE];
                  return (
                    <li key={r.id} className="py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {r.declaredName} <span className="text-slate-500">· CUIT {formatCuit(r.cuit)}</span>
                        </span>
                        {badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : <Badge>{r.status}</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">Enviada el {formatDateTimeAR(r.createdAt)}</p>
                      {r.status === "RECHAZADO" && r.reviewNote && (
                        <p className="mt-1 text-sm text-slate-700">Motivo: {r.reviewNote}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </Card>
      )}

      {isClient && tab === "cuit" && (
        <Card>
          <h2 id="asociar" className="scroll-mt-6 font-semibold text-navy">
            Asociar un CUIT
          </h2>
          <p className="mt-1 mb-4 text-sm text-slate-600">
            Cargalo una sola vez. Si el estudio todavía no tiene ese CUIT, lo ves al instante en tu panel; si ya es de otro
            cliente del estudio, lo confirma el estudio antes de mostrártelo.
          </p>
          <AssociationForm today={todayAR()} />
        </Card>
      )}

      {tab === "datos" && (
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 font-semibold text-navy">Datos personales</h2>
          <ProfileForm name={row.name} phone={row.phone ?? ""} email={row.email} />
        </Card>
        <Card id="clave" className="scroll-mt-6">
          <h2 className="mb-4 font-semibold text-navy">Contraseña</h2>
          {user.mustChangePassword && (
            <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Entraste con una contraseña temporal (la que te pasó el estudio). En "Contraseña actual" escribí esa
              temporal y elegí una nueva.
            </p>
          )}
          <ChangePasswordForm />
        </Card>
      </div>
      )}

      {isClient && tab === "whatsapp" && (
        <Card id="whatsapp" className="scroll-mt-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="font-semibold text-navy">WhatsApp</h2>
            <Badge tone={whatsapp ? "success" : "neutral"}>{whatsapp ? "Vinculado" : "Sin vincular"}</Badge>
          </div>
          {justLinked && (
            <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              Listo: tu WhatsApp quedó vinculado. Escribile “menú” al bot.
            </p>
          )}
          {whatsapp ? (
            <div className="mt-2 space-y-3 text-sm text-slate-700">
              <p>
                Número <strong className="tabular">{maskPhone(whatsapp.address)}</strong>, vinculado el {formatDateTimeAR(whatsapp.linkedAt)}.
                Desde ahí podés consultar tu facturación, deudas y solicitudes.
              </p>
              <UnlinkMyWhatsAppForm />
            </div>
          ) : (
            <div className="mt-2 space-y-3 text-sm text-slate-700">
              <p>
                Para consultar por WhatsApp, generá un código y mandáselo al bot desde tu celular. El código vence en 10 minutos y
                sirve una sola vez. Nunca te vamos a pedir tu contraseña ni tu clave fiscal por WhatsApp.
              </p>
              <LinkCodeForm />
            </div>
          )}
          {card && (
            <div className="mt-4 border-t border-slate-100 pt-4 text-sm text-slate-700">
              <p>
                El WhatsApp de ContadorIA es el <strong className="tabular">{card.phoneDisplay}</strong>. Guardalo en tus contactos para
                encontrarlo rápido y reconocer que somos nosotros.
              </p>
              <a
                href="/contacto.vcf"
                download="ContadorIA.vcf"
                className="mt-2 inline-block rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-navy hover:bg-slate-50"
              >
                Guardar ContadorIA en mis contactos
              </a>
            </div>
          )}
        </Card>
      )}

      {isClient && tab === "fiscal" && (
        <Card>
          <h2 className="font-semibold text-navy">Clave fiscal</h2>
          <div className="mt-1 space-y-2 text-sm text-slate-600">
            <p>
              Es opcional. Si querés que el estudio haga trámites en ARCA por vos, podés dejarla guardada acá. Se guarda cifrada:
              nadie la puede leer en la base de datos, y vos no la volvés a ver (ya la sabés).
            </p>
            <ul className="list-disc space-y-1 pl-5">
              <li>Solo la puede ver el estudio, volviendo a escribir su contraseña.</li>
              <li>Cada vez que la ven queda registrado y te llega un correo.</li>
              <li>La podés reemplazar o borrar cuando quieras. Si la cambiás en ARCA, actualizala acá.</li>
              <li>Nunca la mandes por WhatsApp ni por mensaje: solo se carga en esta pantalla.</li>
            </ul>
          </div>
          {accesses.length === 0 ? (
            <p className="mt-3 text-sm text-slate-600">
              Primero asociá tu CUIT en{" "}
              <Link href="/perfil?pestana=cuit" className="font-medium text-brand-700 hover:underline">
                Mis CUIT
              </Link>
              .
            </p>
          ) : (
            <ul className="mt-4 space-y-4">
              {vaults.map(({ taxpayer, status }) => (
                <li key={taxpayer.id} className="rounded-lg border border-slate-200 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm">
                      <span className="font-medium text-navy">{taxpayer.name}</span>{" "}
                      <span className="text-slate-500">· CUIT {formatCuit(taxpayer.cuit)}</span>
                    </p>
                    <Badge tone={status?.saved ? "success" : "neutral"}>{status?.saved ? "Guardada (cifrada)" : "Sin guardar"}</Badge>
                  </div>
                  {!status?.enabled ? (
                    <p className="mt-2 text-sm text-slate-600">El guardado de la clave fiscal todavía no está disponible.</p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      {status.saved && status.savedAt && (
                        <p className="text-sm text-slate-700">
                          Guardada el {formatDateTimeAR(status.savedAt)}.{" "}
                          {status.views.length === 0
                            ? "El estudio todavía no la vio."
                            : `Última vez que la vio el estudio: ${formatDateTimeAR(status.views[0].at)} (${status.views[0].by}).`}
                        </p>
                      )}
                      <SaveFiscalKeyForm taxpayerId={taxpayer.id} saved={!!status.saved} />
                      {status.saved && <DeleteFiscalKeyForm taxpayerId={taxpayer.id} />}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
