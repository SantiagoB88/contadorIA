import { Badge, Card, type Tone } from "@/components/ui";
import { PADRON_NOT_CONFIGURED, PADRON_STATUS, padronLines, padronStatusLabel, type PadronView } from "@/modules/fiscal/padron";
import { PadronRefreshButton } from "./PadronRefreshButton";

const TONE: Record<string, Tone> = {
  [PADRON_STATUS.VERIFICADO]: "success",
  [PADRON_STATUS.SIN_MONOTRIBUTO]: "warning",
  [PADRON_STATUS.INCOMPLETO]: "warning",
  [PADRON_STATUS.PENDIENTE]: "danger",
};

/** Verificación en ARCA: mismos renglones que el bot (padronLines). El estudio ve además el motivo técnico. */
export function PadronCard({
  view,
  taxpayerId,
  staff = false,
  enabled = true,
  setupHint = null,
}: {
  view: PadronView;
  taxpayerId: string;
  staff?: boolean;
  /** false = el servidor no tiene la conexión con ARCA: se explica en gris y no se ofrece el botón. */
  enabled?: boolean;
  /** Para el estudio: qué falta configurar. */
  setupHint?: string | null;
}) {
  const status = view.last?.status;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-navy">Situación en ARCA</h2>
        <Badge tone={status ? (TONE[status] ?? "neutral") : "neutral"}>{padronStatusLabel(status)}</Badge>
      </div>
      <ul className="mt-2 space-y-1 text-sm text-slate-700">
        {padronLines(view, { staff }).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-500">
        Es la constancia de inscripción de ARCA. No reemplaza la categoría registrada por el estudio ni muestra la facturación.
      </p>
      {enabled ? (
        <div className="mt-3">
          <PadronRefreshButton taxpayerId={taxpayerId} label={status === PADRON_STATUS.PENDIENTE ? "Reintentar" : view.last ? "Actualizar desde ARCA" : "Consultar en ARCA"} />
        </div>
      ) : (
        <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
          <p>{PADRON_NOT_CONFIGURED}</p>
          {staff && setupHint && <p className="mt-1 text-xs text-slate-500">{setupHint}</p>}
        </div>
      )}
    </Card>
  );
}
