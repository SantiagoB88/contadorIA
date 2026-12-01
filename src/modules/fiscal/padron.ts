import type { PadronCheck } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isValidCuit, normalizeCuit } from "@/lib/cuit";
import { formatDateTimeAR } from "@/lib/dates";
import type { CurrentUser } from "@/lib/auth";
import { getAuthorizedTaxpayer } from "@/modules/taxpayers/access";
import { ArcaError, padronConfigProblem, padronConsultant, type PadronPersona, type PadronSource } from "@/providers/padron";

// Verificación de la inscripción de un CUIT en ARCA, guardada en la ficha compartida (PadronCheck). La usan igual
// el bot y la web: los textos salen de padronLines(), así los dos canales muestran lo mismo.
//
// Cuatro resultados:
// - VERIFICADO: ARCA informa monotributo con categoría.
// - SIN_MONOTRIBUTO: ARCA respondió y no informa monotributo (régimen general, o no existe la persona).
// - INCOMPLETO: ARCA respondió pero faltan datos (por ejemplo, monotributo sin categoría o constancia bloqueada).
// - PENDIENTE: no se pudo consultar (falla técnica o consulta no habilitada). Se puede reintentar y se conserva el
//   último dato verificado con su fecha.
//
// Importante: consultar un CUIT no prueba que quien escribe sea el titular. Este módulo no da acceso a nada: el
// acceso sigue saliendo de TaxpayerAccess (alta, aprobación del estudio o vinculación).

export const PADRON_STATUS = {
  VERIFICADO: "VERIFICADO",
  SIN_MONOTRIBUTO: "SIN_MONOTRIBUTO",
  INCOMPLETO: "INCOMPLETO",
  PENDIENTE: "PENDIENTE",
} as const;
export type PadronStatus = (typeof PADRON_STATUS)[keyof typeof PADRON_STATUS];

const CONFIRMED: string[] = [PADRON_STATUS.VERIFICADO, PADRON_STATUS.SIN_MONOTRIBUTO];
/** Una consulta igual reciente se reutiliza (evita consultas repetidas por doble toque o reintentos de WhatsApp). */
const REUSE_MINUTES = 10;
// Alta por WhatsApp: tope por número en 24 horas, para que el bot no sirva para consultar CUIT ajenos en cantidad.
// Los resultados reutilizados no cuentan. Pasado el tope, el alta sigue sin verificar (no se bloquea a nadie).
export const SIGNUP_LIMIT = { cuits: 5, consultas: 15, horas: 24 };

export type PadronView = { last: PadronCheck | null; verified: PadronCheck | null };

type Classified = {
  status: PadronStatus;
  detail: string | null;
};

/** Interpreta la constancia en uno de los cuatro resultados (sin consultar nada). */
export function classifyPersona(p: PadronPersona): Classified {
  const all = [...p.errors.constancia, ...p.errors.monotributo];
  if (p.errors.constancia.some((e) => /no existe persona/i.test(e))) {
    return { status: PADRON_STATUS.SIN_MONOTRIBUTO, detail: "ARCA no tiene registrada una persona con ese CUIT." };
  }
  if (p.monotributo?.category) return { status: PADRON_STATUS.VERIFICADO, detail: null };
  if (p.monotributo) {
    return { status: PADRON_STATUS.INCOMPLETO, detail: p.errors.monotributo[0] ?? "ARCA informa monotributo, pero no la categoría." };
  }
  if (p.errors.constancia.length) return { status: PADRON_STATUS.INCOMPLETO, detail: p.errors.constancia[0] };
  if (p.errors.monotributo.some((e) => /incomplet/i.test(e))) return { status: PADRON_STATUS.INCOMPLETO, detail: p.errors.monotributo[0] };
  if (p.name || p.generalRegimeTaxes.length || p.activities.length) {
    const general = p.generalRegimeTaxes.length ? " Figura inscripto en el régimen general." : "";
    const inactive = p.keyStatus === "INACTIVO" ? " La CUIT figura inactiva." : "";
    return { status: PADRON_STATUS.SIN_MONOTRIBUTO, detail: `ARCA no informa inscripción en el monotributo.${general}${inactive}` };
  }
  return { status: PADRON_STATUS.INCOMPLETO, detail: all[0] ?? "ARCA respondió sin datos de la constancia." };
}

export async function getPadronView(studyId: string, cuit: string): Promise<PadronView> {
  const [last, verified] = await Promise.all([
    prisma.padronCheck.findFirst({ where: { studyId, cuit }, orderBy: { checkedAt: "desc" } }),
    prisma.padronCheck.findFirst({ where: { studyId, cuit, status: { in: CONFIRMED } }, orderBy: { checkedAt: "desc" } }),
  ]);
  return { last, verified };
}

export type ConsultInput = {
  studyId: string;
  cuit: string;
  channel: "WEB" | "WHATSAPP" | "SISTEMA";
  requestedById?: string | null;
  /** true = reintento o "actualizar": consulta aunque haya un resultado reciente (salvo uno de hace menos de un minuto). */
  force?: boolean;
  /** Número que pide la consulta en el alta por WhatsApp: aplica SIGNUP_LIMIT. */
  requestedFrom?: string | null;
};

export type ConsultResult =
  | { ok: true; view: PadronView; reused: boolean }
  | { ok: false; reason: "CUIT_INVALIDO" | "SIN_CONEXION" | "SIN_ACCESO" | "LIMITE"; message: string };

export const PADRON_NOT_CONFIGURED =
  "La conexión con ARCA todavía no está activa. Cuando el estudio la active, vas a poder consultar la inscripción desde acá.";

/** Hay consulta al padrón configurada en este servidor (certificado y variables). Sin ella no se ofrece el botón. */
export function padronEnabled(): boolean {
  return !!padronConsultant();
}

/**
 * Consulta el padrón y guarda el resultado en la ficha. Nunca tira por fallas de ARCA: las guarda como PENDIENTE.
 * Si el servidor no tiene ARCA configurado no se guarda nada (no hubo consulta) y se devuelve SIN_CONEXION.
 */
export async function consultPadron(input: ConsultInput): Promise<ConsultResult> {
  const cuit = normalizeCuit(input.cuit);
  if (!isValidCuit(cuit)) return { ok: false, reason: "CUIT_INVALIDO", message: "El CUIT no es válido." };
  const consultant = padronConsultant();
  if (!consultant) return { ok: false, reason: "SIN_CONEXION", message: PADRON_NOT_CONFIGURED };
  const before = await getPadronView(input.studyId, cuit);
  const ageMin = before.last ? (Date.now() - before.last.checkedAt.getTime()) / 60_000 : Infinity;
  const pending = before.last?.status === PADRON_STATUS.PENDIENTE;
  // Un reintento después de una falla va enseguida (salvo un doble toque); una consulta buena se reutiliza un rato.
  const reuse = before.last && (input.force ? ageMin < (pending ? 0.1 : 1) : !pending && ageMin < REUSE_MINUTES);
  if (reuse) return { ok: true, view: before, reused: true };
  if (input.requestedFrom && (await overSignupLimit(input.requestedFrom, cuit))) {
    return { ok: false, reason: "LIMITE", message: "Se alcanzó el máximo de consultas a ARCA desde este número por hoy." };
  }

  let row: Omit<PadronCheck, "id" | "checkedAt">;
  const base = { studyId: input.studyId, cuit, channel: input.channel, requestedById: input.requestedById ?? null, requestedFrom: input.requestedFrom ?? null };
  const empty = { legalName: null, personType: null, category: null, categorySince: null, activity: null, monotributoSince: null };
  {
    try {
      const p = await consultant.consult(cuit);
      const c = classifyPersona(p);
      row = {
        ...base,
        source: consultant.source,
        status: c.status,
        detail: c.detail,
        legalName: p.name,
        personType: p.personType,
        category: p.monotributo?.category ?? null,
        categorySince: p.monotributo?.categorySince ?? null,
        activity: p.monotributo?.activity ?? p.activities[0] ?? null,
        monotributoSince: p.monotributo?.since ?? p.monotributo?.activitySince ?? null,
      };
    } catch (err) {
      const detail =
        err instanceof ArcaError && err.kind === "CONFIG"
          ? `Problema de configuración con ARCA: ${err.message}`
          : "ARCA no respondió o devolvió un error técnico.";
      row = { ...base, ...empty, source: consultant.source as PadronSource, status: PADRON_STATUS.PENDIENTE, detail };
      if (!(err instanceof ArcaError)) console.error("[padrón] error inesperado:", err instanceof Error ? err.message : "desconocido");
    }
  }
  await prisma.padronCheck.create({ data: row });
  await audit({ studyId: input.studyId, actorId: input.requestedById ?? null, action: "PADRON_CONSULTA", entity: "PadronCheck", entityId: cuit, detail: `${row.status} (${row.source}, ${input.channel})` });
  return { ok: true, view: await getPadronView(input.studyId, cuit), reused: false };
}

async function overSignupLimit(from: string, cuit: string): Promise<boolean> {
  const since = new Date(Date.now() - SIGNUP_LIMIT.horas * 3_600_000);
  const rows = await prisma.padronCheck.findMany({ where: { requestedFrom: from, checkedAt: { gte: since } }, select: { cuit: true } });
  if (rows.length >= SIGNUP_LIMIT.consultas) return true;
  const cuits = new Set(rows.map((r) => r.cuit));
  return !cuits.has(cuit) && cuits.size >= SIGNUP_LIMIT.cuits;
}

/** Actualizar o reintentar desde la ficha de un contribuyente (web o bot), con la autorización de siempre. */
export async function refreshTaxpayerPadron(user: CurrentUser, taxpayerId: string, channel: "WEB" | "WHATSAPP"): Promise<ConsultResult> {
  const taxpayer = await getAuthorizedTaxpayer(user, taxpayerId);
  if (!taxpayer) return { ok: false, reason: "SIN_ACCESO", message: "No tenés acceso a ese contribuyente." };
  return consultPadron({ studyId: taxpayer.studyId, cuit: taxpayer.cuit, channel, requestedById: user.id, force: true });
}

// ── Textos compartidos (bot y web) ───────────────────────────────────────────────────────────────────────────

const SOURCE_NOTE: Record<string, string> = {
  ARCA_HOMOLOGACION: " (ARCA homologación: ambiente de prueba)",
  ARCA_PRODUCCION: "",
  SIMULADO: " (DEMO: padrón simulado, no es ARCA)",
  SIN_CONEXION: "",
};

const when = (c: PadronCheck) => formatDateTimeAR(c.checkedAt);
const sourceNote = (c: PadronCheck) => SOURCE_NOTE[c.source] ?? "";

export function padronStatusLabel(status: string | null | undefined): string {
  if (status === PADRON_STATUS.VERIFICADO) return "Inscripción y categoría verificadas";
  if (status === PADRON_STATUS.SIN_MONOTRIBUTO) return "Sin inscripción en monotributo";
  if (status === PADRON_STATUS.INCOMPLETO) return "Respuesta incompleta de ARCA";
  if (status === PADRON_STATUS.PENDIENTE) return "Verificación pendiente";
  return "Sin consultar";
}

/** Renglones para mostrar la verificación. `staff` agrega el detalle técnico (solo el estudio lo ve). */
export function padronLines(view: PadronView, opts: { staff?: boolean } = {}): string[] {
  const { last, verified } = view;
  if (!last) return ["Todavía no consultamos la inscripción en ARCA."];
  const lines: string[] = [];
  const describe = (c: PadronCheck) => {
    if (c.status === PADRON_STATUS.VERIFICADO) {
      return `Monotributo, categoría ${c.category}${c.categorySince ? ` (desde ${c.categorySince.slice(5)}/${c.categorySince.slice(0, 4)})` : ""}. Consulta del ${when(c)}${sourceNote(c)}.`;
    }
    return `${c.detail ?? "ARCA no informa inscripción en el monotributo."} Consulta del ${when(c)}${sourceNote(c)}.`;
  };
  if (last.status === PADRON_STATUS.PENDIENTE) {
    lines.push(`Verificación pendiente: no pudimos consultar ARCA el ${when(last)}.`);
    if (opts.staff && last.detail) lines.push(`Motivo: ${last.detail}`);
    lines.push(verified ? `Último dato verificado: ${describe(verified)}` : "Todavía no hay un dato verificado de ARCA.");
    return lines;
  }
  lines.push(`${padronStatusLabel(last.status)}: ${describe(last)}`);
  if (last.status === PADRON_STATUS.INCOMPLETO && verified) lines.push(`Último dato verificado: ${describe(verified)}`);
  if (last.legalName) lines.push(`Nombre en ARCA: ${last.legalName}.`);
  if (last.activity) lines.push(`Actividad en ARCA: ${last.activity}.`);
  return lines;
}

/** Mes de inicio informado por ARCA (AAAA-MM), si hay. ARCA no da el día: hay que pedirlo. */
export function arcaStartMonth(view: PadronView): string | null {
  return view.verified?.monotributoSince ?? view.last?.monotributoSince ?? null;
}

/** Texto para el estudio cuando falta la conexión: qué falta (nombres de variables, nunca valores). */
export function padronSetupHint(): string | null {
  const problem = padronConfigProblem();
  return problem ? `Falta el certificado de ARCA en el servidor. ${problem} La guía está en docs/arca-integracion.md.` : null;
}
