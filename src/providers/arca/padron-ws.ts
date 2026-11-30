import type { ArcaCredentials } from "./config";
import { ArcaError, getTicket, postSoap, soapFault } from "./wsaa";
import { childText, childrenOf, find, parseXml, type XmlNode } from "./xml";

// Cliente del servicio "Consulta a Padrón Constancia de Inscripción" (ws_sr_constancia_inscripcion), método
// getPersona_v2. Manual oficial V4.1 (marzo 2026). Solo lee la constancia; no prueba que quien consulta sea el
// titular del CUIT.

export const PADRON_SERVICE = "ws_sr_constancia_inscripcion";
const NS = "http://a5.soap.ws.server.puc.sr/";
const MONOTRIBUTO_TAX_ID = "20";
const IVA_TAX_ID = "30";
const IVA_EXENTO_TAX_ID = "32";

/** Datos de la constancia, ya ordenados. Los períodos de ARCA vienen como AAAAMM y se pasan a AAAA-MM. */
export type PadronPersona = {
  cuit: string;
  personType: string | null; // FISICA | JURIDICA
  keyStatus: string | null; // ACTIVO | INACTIVO
  name: string | null;
  monotributo: {
    category: string | null; // letra (A…K) si se pudo leer
    categoryDescription: string | null;
    categorySince: string | null; // AAAA-MM
    activity: string | null;
    activitySince: string | null; // AAAA-MM
    since: string | null; // AAAA-MM: alta del impuesto 20 (monotributo)
  } | null;
  generalRegimeTaxes: { id: string; description: string; status: string | null }[];
  activities: string[];
  errors: { constancia: string[]; monotributo: string[]; regimenGeneral: string[] };
  serverTime: string | null;
};

/** "201803" → "2018-03"; "20180315" → "2018-03-15" (cuando ARCA da la fecha completa). */
export function arcaPeriod(value: string | null): string | null {
  if (!value) return null;
  const m = value.match(/^(\d{4})(\d{2})(\d{2})?$/);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return m[3] ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
}

const errorsOf = (node: XmlNode | undefined) =>
  node ? [...childrenOf(node, "error").map((e) => e.text.trim()), ...childrenOf(node, "mensaje").map((e) => e.text.trim())].filter(Boolean) : [];

const clean = (s: string | null) => (s ? s.replace(/\s+/g, " ").trim() : null);

export function parsePersona(xml: string, cuit: string): PadronPersona {
  const doc = parseXml(xml);
  const ret = find(doc, "personaReturn");
  if (!ret) throw new ArcaError("El padrón respondió sin datos de la persona.", "TECNICO", "sin-persona");
  const general = find(ret, "datosGenerales");
  const mono = find(ret, "datosMonotributo");
  const regimen = find(ret, "datosRegimenGeneral");

  const razon = clean(childText(general, "razonSocial"));
  const fullName = [clean(childText(general, "apellido")), clean(childText(general, "nombre"))].filter(Boolean).join(" ");

  let monotributo: PadronPersona["monotributo"] = null;
  if (mono) {
    const cat = find(mono, "categoriaMonotributo");
    const act = find(mono, "actividadMonotributista");
    const tax = childrenOf(mono, "impuesto").find((t) => childText(t, "idImpuesto") === MONOTRIBUTO_TAX_ID);
    const catDesc = clean(childText(cat, "descripcionCategoria"));
    const letter = catDesc?.match(/^([A-K])\b/)?.[1] ?? null;
    monotributo = {
      category: letter,
      categoryDescription: catDesc,
      categorySince: arcaPeriod(childText(cat, "periodo")),
      activity: clean(childText(act, "descripcionActividad")),
      activitySince: arcaPeriod(childText(act, "periodo")),
      since: arcaPeriod(childText(tax, "periodo")),
    };
  }

  const generalRegimeTaxes = childrenOf(regimen, "impuesto").map((t) => ({
    id: childText(t, "idImpuesto") ?? "",
    description: clean(childText(t, "descripcionImpuesto")) ?? "",
    status: childText(t, "estadoImpuesto"),
  }));
  const activities = [...childrenOf(regimen, "actividad"), ...childrenOf(mono, "actividad")]
    .sort((a, b) => Number(childText(a, "orden") ?? 99) - Number(childText(b, "orden") ?? 99))
    .map((a) => clean(childText(a, "descripcionActividad")))
    .filter((a): a is string => !!a);

  return {
    cuit: childText(general, "idPersona") ?? childText(find(ret, "errorConstancia"), "idPersona") ?? cuit,
    personType: childText(general, "tipoPersona"),
    keyStatus: childText(general, "estadoClave"),
    name: razon ?? (fullName || null),
    monotributo,
    generalRegimeTaxes,
    activities,
    errors: {
      constancia: errorsOf(find(ret, "errorConstancia")),
      monotributo: errorsOf(find(ret, "errorMonotributo")),
      regimenGeneral: errorsOf(find(ret, "errorRegimenGeneral")),
    },
    serverTime: childText(find(ret, "metadata"), "fechaHora"),
  };
}

/** Condición frente al IVA deducida de la constancia (para receptores de facturas), o null si no es clara. */
export function taxConditionOf(p: PadronPersona): string | null {
  if (p.monotributo) return "MONOTRIBUTO";
  const active = (id: string) => p.generalRegimeTaxes.some((t) => t.id === id && (!t.status || t.status === "AC"));
  if (active(IVA_TAX_ID)) return "RESPONSABLE_INSCRIPTO";
  if (active(IVA_EXENTO_TAX_ID)) return "EXENTO";
  return null;
}

export async function getPersonaV2(cred: ArcaCredentials, cuit: string): Promise<PadronPersona> {
  const ta = await getTicket(cred, PADRON_SERVICE);
  const envelope =
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:a5="${NS}"><soapenv:Header/><soapenv:Body>` +
    `<a5:getPersona_v2><token>${ta.token}</token><sign>${ta.sign}</sign><cuitRepresentada>${cred.cuit}</cuitRepresentada><idPersona>${cuit}</idPersona></a5:getPersona_v2>` +
    "</soapenv:Body></soapenv:Envelope>";
  const xml = await postSoap(cred.padronUrl, envelope, "");
  let fault: { code: string; message: string } | null;
  try {
    fault = soapFault(xml);
  } catch {
    throw new ArcaError("La respuesta del padrón no se pudo leer.", "TECNICO", "xml");
  }
  if (fault) {
    // "No existe persona con ese Id" llega como Fault en algunas versiones: es una respuesta, no una falla.
    if (/no existe persona/i.test(fault.message)) {
      return { cuit, personType: null, keyStatus: null, name: null, monotributo: null, generalRegimeTaxes: [], activities: [], errors: { constancia: [fault.message], monotributo: [], regimenGeneral: [] }, serverTime: null };
    }
    const config = /token|sign|autoriz|represent|cuitRepresentada|expir/i.test(fault.message);
    throw new ArcaError(`El padrón rechazó la consulta: ${fault.message}`, config ? "CONFIG" : "TECNICO", fault.code || "fault");
  }
  try {
    return parsePersona(xml, cuit);
  } catch (err) {
    if (err instanceof ArcaError) throw err;
    throw new ArcaError("La respuesta del padrón no se pudo leer.", "TECNICO", "xml");
  }
}

/** Verificación del servicio (no requiere autenticación): appserver, authserver y dbserver en OK. */
export async function padronDummy(url: string): Promise<{ appserver: string | null; authserver: string | null; dbserver: string | null }> {
  const xml = await postSoap(url, `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:a5="${NS}"><soapenv:Header/><soapenv:Body><a5:dummy/></soapenv:Body></soapenv:Envelope>`, "");
  const ret = find(parseXml(xml), "return");
  return { appserver: childText(ret, "appserver"), authserver: childText(ret, "authserver"), dbserver: childText(ret, "dbserver") };
}
