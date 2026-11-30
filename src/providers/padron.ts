// Consulta de la constancia de inscripción de un CUIT en el padrón de ARCA (ws_sr_constancia_inscripcion,
// getPersona_v2), autenticada con el WSAA y el certificado del estudio (nunca la clave fiscal de un cliente).
// Ver docs/arca-integracion.md.
//
// Qué fuente se usa (ARCA_PADRON_ENV):
// - HOMOLOGACION o PRODUCCION, con su certificado configurado → ARCA de verdad;
// - SIMULADO, solo con APP_MODE=DEMO → datos inventados y marcados como DEMO (para probar recorridos sin certificado);
// - nada → sin consulta: los recorridos piden los datos a mano y la ficha muestra "Verificación pendiente".
// Nunca se devuelve un dato inventado como si viniera de ARCA. Validar el dígito verificador de un CUIT no confirma
// que exista ni que esté inscripto: eso solo lo dice el padrón.
import { APP_MODE } from "@/lib/constants";
import { arcaCredentials, ENV_LABEL, missingArcaConfig, parseArcaEnv } from "./arca/config";
import { getPersonaV2, taxConditionOf, type PadronPersona } from "./arca/padron-ws";
import { ArcaError } from "./arca/wsaa";

export type { PadronPersona } from "./arca/padron-ws";
export { ArcaError } from "./arca/wsaa";

export type PadronSource = "ARCA_HOMOLOGACION" | "ARCA_PRODUCCION" | "SIMULADO";

export const PADRON_SOURCE_LABEL: Record<PadronSource, string> = {
  ARCA_HOMOLOGACION: ENV_LABEL.HOMOLOGACION,
  ARCA_PRODUCCION: ENV_LABEL.PRODUCCION,
  SIMULADO: "padrón simulado (DEMO, no es ARCA)",
};

/** Consulta de la constancia completa. Tira ArcaError ante fallas técnicas o de configuración. */
export interface PadronConsultant {
  source: PadronSource;
  consult(cuit: string): Promise<PadronPersona>;
}

// ── Padrón simulado (solo DEMO) ──────────────────────────────────────────────────────────────────────────────
// Con los dígitos 3 y 4 del CUIT se elige el caso, para poder probar cada resultado:
//   99 → ARCA no responde · 98 → respuesta incompleta (monotributo sin categoría) · 97 → no existe la persona
//   prefijo 30/33/34 → persona jurídica en régimen general (sin monotributo) · resto → monotributista verificado.
const LETTERS = "ABCDEFGHIJK";
export const simulatedPadron: PadronConsultant = {
  source: "SIMULADO",
  async consult(cuit) {
    const tag = cuit.slice(2, 4);
    const base: PadronPersona = {
      cuit,
      personType: "FISICA",
      keyStatus: "ACTIVO",
      name: `CONTRIBUYENTE DEMO ${cuit.slice(2, 10)}`,
      monotributo: null,
      generalRegimeTaxes: [],
      activities: [],
      errors: { constancia: [], monotributo: [], regimenGeneral: [] },
      serverTime: new Date().toISOString(),
    };
    if (tag === "99") throw new ArcaError("ARCA no respondió (simulado).", "TECNICO", "simulado");
    if (tag === "97") return { ...base, name: null, personType: null, keyStatus: null, errors: { ...base.errors, constancia: ["No existe persona con ese Id"] } };
    if (["30", "33", "34"].includes(cuit.slice(0, 2))) {
      return { ...base, personType: "JURIDICA", name: `EMPRESA DEMO ${cuit.slice(2, 10)} SA`, generalRegimeTaxes: [{ id: "30", description: "IVA", status: "AC" }], activities: ["VENTA AL POR MAYOR"] };
    }
    const digits = cuit.split("").reduce((a, d) => a + Number(d), 0);
    const letter = LETTERS[digits % 4]; // A–D: categorías habituales de la demo
    if (tag === "98") {
      return { ...base, monotributo: { category: null, categoryDescription: null, categorySince: null, activity: "SERVICIOS DEMO", activitySince: "2024-03", since: "2024-03" }, errors: { ...base.errors, monotributo: ["Datos de monotributo incompletos- no posee categoría."] } };
    }
    return {
      ...base,
      monotributo: { category: letter, categoryDescription: `${letter} LOCACIONES DE SERVICIO`, categorySince: "2025-02", activity: "PREST. DE SERVICIO O LOCACIÓN", activitySince: "2023-04", since: "2023-04" },
      activities: ["SERVICIOS DE DISEÑO (DEMO)"],
    };
  },
};

// ── Elección de la fuente ────────────────────────────────────────────────────────────────────────────────────
const holder = globalThis as unknown as { contadoriaPadronConsultant?: PadronConsultant | null; contadorSmartPadron?: PadronProvider };

function configuredConsultant(): PadronConsultant | null {
  const raw = (process.env.ARCA_PADRON_ENV ?? "").trim().toUpperCase();
  if (raw === "SIMULADO") return APP_MODE === "DEMO" ? simulatedPadron : null;
  const env = parseArcaEnv(raw);
  if (!env) return null;
  const cred = arcaCredentials(env);
  if (!cred) return null;
  return { source: env === "PRODUCCION" ? "ARCA_PRODUCCION" : "ARCA_HOMOLOGACION", consult: (cuit) => getPersonaV2(cred, cuit) };
}

/** Fuente activa del padrón, o null si no hay consulta configurada. */
export function padronConsultant(): PadronConsultant | null {
  if (holder.contadoriaPadronConsultant !== undefined) return holder.contadoriaPadronConsultant;
  return configuredConsultant();
}

/** Por qué no hay consulta (para el estudio y el diagnóstico; nombres de variables, nunca valores). */
export function padronConfigProblem(): string | null {
  if (padronConsultant()) return null;
  const raw = (process.env.ARCA_PADRON_ENV ?? "").trim().toUpperCase();
  if (raw === "SIMULADO") return "ARCA_PADRON_ENV=SIMULADO solo funciona con APP_MODE=DEMO.";
  const env = parseArcaEnv(raw);
  if (!env) return "Falta ARCA_PADRON_ENV (HOMOLOGACION o PRODUCCION).";
  return `Faltan variables del certificado: ${missingArcaConfig(env).join(", ")}.`;
}

/** Solo para pruebas automáticas: reemplaza la fuente (null = sin consulta; undefined = la configurada). */
export function setPadronConsultantForTests(consultant: PadronConsultant | null | undefined) {
  holder.contadoriaPadronConsultant = consultant;
}

// ── Consulta simple para receptores de facturas (razón social y condición frente al IVA) ─────────────────────
export type PadronResult =
  | { status: "ENCONTRADO"; legalName: string; taxCondition: string | null; source: string }
  | { status: "NO_ENCONTRADO"; source: string }
  | { status: "NO_DISPONIBLE"; reason: string };

export interface PadronProvider {
  lookup(cuit: string): Promise<PadronResult>;
}

/** Solo para pruebas automáticas: reemplaza la consulta de receptores por un doble de prueba. */
export function setPadronForTests(provider: PadronProvider | null) {
  holder.contadorSmartPadron = provider ?? undefined;
}

/** Hay una consulta conectada (ARCA, el simulador de la demo o un doble de prueba). */
export function padronAvailable(): boolean {
  return !!holder.contadorSmartPadron || !!padronConsultant();
}

/** Consulta con manejo de errores: si el servicio falla, se informa como no disponible (nunca se inventa un dato). */
export async function lookupCuit(cuit: string): Promise<PadronResult> {
  try {
    if (holder.contadorSmartPadron) return await holder.contadorSmartPadron.lookup(cuit);
    const consultant = padronConsultant();
    if (!consultant) return { status: "NO_DISPONIBLE", reason: "la consulta al padrón de ARCA no está configurada en este servidor" };
    const p = await consultant.consult(cuit);
    const source = PADRON_SOURCE_LABEL[consultant.source];
    if (!p.name) return { status: "NO_ENCONTRADO", source };
    return { status: "ENCONTRADO", legalName: p.name, taxCondition: taxConditionOf(p), source };
  } catch {
    return { status: "NO_DISPONIBLE", reason: "el servicio de ARCA no respondió" };
  }
}
