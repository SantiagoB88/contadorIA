import type { ArcaCredentials } from "./config";
import { ArcaError, getTicket, postSoap, soapFault } from "./wsaa";
import { childText, childrenOf, find, parseXml, type XmlNode } from "./xml";

// Cliente de WSFEv1 (Factura electrónica, servicio "wsfe"). Solo lo necesario para la factura C de un monotributista:
// último comprobante autorizado, pedido de CAE y consulta de un comprobante (para no reemitir si se perdió la respuesta).
// Manual oficial del desarrollador de WSFEv1 (RG 4291 y modificatorias): https://www.arca.gob.ar/fe/ayuda/webservice.asp

export const WSFE_SERVICE = "wsfe";
const NS = "http://ar.gov.afip.dif.FEV1/";
/** Tipo de comprobante 11 = Factura C; 13 = Nota de crédito C. */
export const CBTE_FACTURA_C = 11;
export const CBTE_NOTA_CREDITO_C = 13;

export type WsfeMessage = { code: string; msg: string };

export type CaeRequest = {
  pointOfSale: number;
  cbteType: number;
  number: number;
  concept: 1 | 2 | 3; // 1 productos · 2 servicios · 3 ambos
  docType: number; // 80 CUIT · 96 DNI · 99 sin identificar
  docNumber: string;
  date: string; // YYYY-MM-DD
  totalCents: bigint;
  serviceFrom?: string; // YYYY-MM-DD (servicios)
  serviceTo?: string;
  paymentDue?: string;
  receiverVatCondition: number; // CondicionIVAReceptorId
  /** Nota de crédito: el comprobante que anula (CbtesAsoc). */
  associated?: { type: number; pointOfSale: number; number: number; cuit: string; date: string };
};

export type CaeResponse =
  | { result: "A"; cae: string; caeDueDate: string; observations: WsfeMessage[] }
  | { result: "R" | "P"; errors: WsfeMessage[]; observations: WsfeMessage[] };

export type ConsultedInvoice = { number: number; cae: string | null; caeDueDate: string | null; totalCents: bigint; docNumber: string; date: string; result: string | null };

/** Lo que necesita la emisión. La implementación real habla con ARCA; las pruebas usan un doble. */
export interface WsfeClient {
  readonly env: "HOMOLOGACION" | "PRODUCCION" | "PRUEBA";
  lastAuthorized(emitterCuit: string, pointOfSale: number, cbteType: number): Promise<number>;
  requestCae(emitterCuit: string, req: CaeRequest): Promise<CaeResponse>;
  /** null si ARCA no tiene ese comprobante. */
  consult(emitterCuit: string, pointOfSale: number, cbteType: number, number: number): Promise<ConsultedInvoice | null>;
}

const amount = (cents: bigint) => {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  return `${neg ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
};
const ymdCompact = (d: string) => d.replace(/-/g, "");
const fromCompact = (d: string | null) => (d && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null);
const toCents = (v: string | null) => {
  if (!v) return 0n;
  const [i, dec = ""] = v.trim().split(".");
  const sign = i.startsWith("-") ? -1n : 1n;
  return sign * (BigInt(i.replace("-", "") || "0") * 100n + BigInt((dec + "00").slice(0, 2)));
};

const messages = (node: XmlNode | undefined, item: string): WsfeMessage[] =>
  childrenOf(node, item).map((e) => ({ code: childText(e, "Code") ?? "", msg: (childText(e, "Msg") ?? "").replace(/\s+/g, " ") }));

/** Arma el detalle de la factura C en el orden que exige el esquema de WSFEv1. */
export function caeRequestXml(req: CaeRequest): string {
  const services = req.concept !== 1;
  const parts = [
    `<ar:Concepto>${req.concept}</ar:Concepto>`,
    `<ar:DocTipo>${req.docType}</ar:DocTipo>`,
    `<ar:DocNro>${req.docNumber.replace(/\D/g, "") || "0"}</ar:DocNro>`,
    `<ar:CbteDesde>${req.number}</ar:CbteDesde>`,
    `<ar:CbteHasta>${req.number}</ar:CbteHasta>`,
    `<ar:CbteFch>${ymdCompact(req.date)}</ar:CbteFch>`,
    `<ar:ImpTotal>${amount(req.totalCents)}</ar:ImpTotal>`,
    "<ar:ImpTotConc>0.00</ar:ImpTotConc>",
    `<ar:ImpNeto>${amount(req.totalCents)}</ar:ImpNeto>`, // factura C: el neto es el total (sin IVA discriminado)
    "<ar:ImpOpEx>0.00</ar:ImpOpEx>",
    "<ar:ImpTrib>0.00</ar:ImpTrib>",
    "<ar:ImpIVA>0.00</ar:ImpIVA>",
    ...(services
      ? [
          `<ar:FchServDesde>${ymdCompact(req.serviceFrom ?? req.date)}</ar:FchServDesde>`,
          `<ar:FchServHasta>${ymdCompact(req.serviceTo ?? req.date)}</ar:FchServHasta>`,
          `<ar:FchVtoPago>${ymdCompact(req.paymentDue ?? req.date)}</ar:FchVtoPago>`,
        ]
      : []),
    "<ar:MonId>PES</ar:MonId>",
    "<ar:MonCotiz>1</ar:MonCotiz>",
    `<ar:CondicionIVAReceptorId>${req.receiverVatCondition}</ar:CondicionIVAReceptorId>`,
    ...(req.associated
      ? [
          "<ar:CbtesAsoc><ar:CbteAsoc>" +
            `<ar:Tipo>${req.associated.type}</ar:Tipo><ar:PtoVta>${req.associated.pointOfSale}</ar:PtoVta><ar:Nro>${req.associated.number}</ar:Nro>` +
            `<ar:Cuit>${req.associated.cuit}</ar:Cuit><ar:CbteFch>${ymdCompact(req.associated.date)}</ar:CbteFch>` +
            "</ar:CbteAsoc></ar:CbtesAsoc>",
        ]
      : []),
  ];
  return (
    `<ar:FeCAEReq><ar:FeCabReq><ar:CantReg>1</ar:CantReg><ar:PtoVta>${req.pointOfSale}</ar:PtoVta><ar:CbteTipo>${req.cbteType}</ar:CbteTipo></ar:FeCabReq>` +
    `<ar:FeDetReq><ar:FECAEDetRequest>${parts.join("")}</ar:FECAEDetRequest></ar:FeDetReq></ar:FeCAEReq>`
  );
}

/** Lee la respuesta de FECAESolicitar. */
export function parseCaeResponse(xml: string): CaeResponse {
  const doc = parseXml(xml);
  const result = find(doc, "FECAESolicitarResult");
  if (!result) throw new ArcaError("WSFE respondió sin resultado.", "TECNICO", "sin-resultado");
  const det = find(result, "FECAEDetResponse");
  const errors = messages(find(result, "Errors"), "Err");
  const observations = messages(find(det, "Observaciones"), "Obs");
  const verdict = childText(det, "Resultado") ?? childText(find(result, "FeCabResp"), "Resultado");
  const cae = childText(det, "CAE");
  const due = fromCompact(childText(det, "CAEFchVto"));
  if (verdict === "A" && cae && due) return { result: "A", cae, caeDueDate: due, observations };
  return { result: verdict === "P" ? "P" : "R", errors, observations };
}

function envelope(method: string, auth: { token: string; sign: string; cuit: string } | null, inner: string) {
  const authXml = auth ? `<ar:Auth><ar:Token>${auth.token}</ar:Token><ar:Sign>${auth.sign}</ar:Sign><ar:Cuit>${auth.cuit}</ar:Cuit></ar:Auth>` : "";
  return `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${NS}"><soap:Header/><soap:Body><ar:${method}>${authXml}${inner}</ar:${method}></soap:Body></soap:Envelope>`;
}

/** Errores de WSFE que son de configuración (token, relaciones, punto de venta): reintentar no los arregla. */
const CONFIG_ERRORS = /^(600|601|1000|10004|10005)$/;

async function call(cred: ArcaCredentials, emitterCuit: string, method: string, inner: string): Promise<XmlNode> {
  const ta = await getTicket(cred, WSFE_SERVICE);
  const xml = await postSoap(cred.wsfeUrl, envelope(method, { token: ta.token, sign: ta.sign, cuit: emitterCuit }, inner), `${NS}${method}`);
  let doc: XmlNode;
  try {
    const fault = soapFault(xml);
    if (fault) throw new ArcaError(`WSFE rechazó el pedido: ${fault.message}`, "TECNICO", fault.code);
    doc = parseXml(xml);
  } catch (err) {
    if (err instanceof ArcaError) throw err;
    throw new ArcaError("La respuesta de WSFE no se pudo leer.", "TECNICO", "xml");
  }
  return doc;
}

/** Cliente real contra ARCA (homologación o producción, según las credenciales). */
export function arcaWsfeClient(cred: ArcaCredentials): WsfeClient {
  return {
    env: cred.env,
    async lastAuthorized(emitterCuit, pointOfSale, cbteType) {
      const doc = await call(cred, emitterCuit, "FECompUltimoAutorizado", `<ar:PtoVta>${pointOfSale}</ar:PtoVta><ar:CbteTipo>${cbteType}</ar:CbteTipo>`);
      const res = find(doc, "FECompUltimoAutorizadoResult");
      const errs = messages(find(res, "Errors"), "Err");
      if (errs.length) {
        throw new ArcaError(`ARCA: ${errs.map((e) => `${e.code} ${e.msg}`).join("; ")}`, errs.some((e) => CONFIG_ERRORS.test(e.code)) ? "CONFIG" : "TECNICO", errs[0].code);
      }
      const n = Number(childText(res, "CbteNro"));
      if (!Number.isInteger(n) || n < 0) throw new ArcaError("ARCA no informó el último comprobante.", "TECNICO", "sin-numero");
      return n;
    },
    async requestCae(emitterCuit, req) {
      const ta = await getTicket(cred, WSFE_SERVICE);
      const xml = await postSoap(
        cred.wsfeUrl,
        envelope("FECAESolicitar", { token: ta.token, sign: ta.sign, cuit: emitterCuit }, caeRequestXml(req)),
        `${NS}FECAESolicitar`,
      );
      const fault = soapFault(xml);
      if (fault) throw new ArcaError(`WSFE rechazó el pedido: ${fault.message}`, "TECNICO", fault.code);
      return parseCaeResponse(xml);
    },
    async consult(emitterCuit, pointOfSale, cbteType, number) {
      const doc = await call(
        cred,
        emitterCuit,
        "FECompConsultar",
        `<ar:FeCompConsReq><ar:CbteTipo>${cbteType}</ar:CbteTipo><ar:CbteNro>${number}</ar:CbteNro><ar:PtoVta>${pointOfSale}</ar:PtoVta></ar:FeCompConsReq>`,
      );
      const res = find(doc, "FECompConsultarResult");
      const errs = messages(find(res, "Errors"), "Err");
      // 602: "No existen datos en nuestros registros para los parametros ingresados".
      if (errs.some((e) => e.code === "602")) return null;
      if (errs.length) throw new ArcaError(`ARCA: ${errs.map((e) => `${e.code} ${e.msg}`).join("; ")}`, "TECNICO", errs[0].code);
      const g = find(res, "ResultGet");
      if (!g) return null;
      return {
        number: Number(childText(g, "CbteDesde") ?? number),
        cae: childText(g, "CodAutorizacion"),
        caeDueDate: fromCompact(childText(g, "FchVto")),
        totalCents: toCents(childText(g, "ImpTotal")),
        docNumber: childText(g, "DocNro") ?? "",
        date: fromCompact(childText(g, "CbteFch")) ?? "",
        result: childText(g, "Resultado"),
      };
    },
  };
}

export type PointOfSale = { number: number; emissionType: string | null; blocked: string | null; droppedOn: string | null };

/**
 * Puntos de venta habilitados para web services (FEParamGetPtosVenta). Solo lectura. Devuelve también los errores
 * tal como los informa ARCA (602 = no hay puntos de venta para web services).
 */
export async function pointsOfSale(cred: ArcaCredentials, emitterCuit: string): Promise<{ points: PointOfSale[]; errors: WsfeMessage[] }> {
  const doc = await call(cred, emitterCuit, "FEParamGetPtosVenta", "");
  const res = find(doc, "FEParamGetPtosVentaResult");
  const points = childrenOf(find(res, "ResultGet"), "PtoVenta").map((p) => ({
    number: Number(childText(p, "Nro")),
    emissionType: childText(p, "EmisionTipo"),
    blocked: childText(p, "Bloqueado"),
    droppedOn: childText(p, "FchBaja"),
  }));
  return { points, errors: messages(find(res, "Errors"), "Err") };
}

/** Verificación del servicio (sin credenciales): AppServer, DbServer y AuthServer en OK. */
export async function wsfeDummy(url: string) {
  const xml = await postSoap(url, envelope("FEDummy", null, ""), `${NS}FEDummy`);
  const r = find(parseXml(xml), "FEDummyResult");
  return { app: childText(r, "AppServer"), db: childText(r, "DbServer"), auth: childText(r, "AuthServer") };
}
