import { arcaCredentials, parseArcaEnv } from "./config";
import { arcaWsfeClient, type WsfeClient } from "./wsfe";

// Qué comprobantes se piden a ARCA (WSFEv1) y cuáles siguen en simulación.
//
//   ARCA_WSFE_ENV        HOMOLOGACION | PRODUCCION | (vacío = todo simulado, como hasta ahora)
//   ARCA_HOMO_PTO_VTA    punto de venta habilitado para web services (homologación). ARCA_PROD_PTO_VTA en producción.
//   ARCA_WSFE_CUITS      CUIT emisores habilitados, separados por coma. Por defecto, el CUIT del certificado
//                        (en homologación solo se puede emitir para los CUIT autorizados en WSASS).
//   ARCA_WSFE_CONCEPTO   1 productos · 2 servicios (por defecto) · 3 ambos.
// Usa el mismo certificado y la misma clave que el padrón (ARCA_HOMO_* / ARCA_PROD_*), con el servicio "wsfe".

export type WsfeSetup = { client: WsfeClient; pointOfSale: number; cuits: string[]; concept: 1 | 2 | 3 };

const holder = globalThis as unknown as { contadoriaWsfe?: WsfeSetup | null };

export function wsfeSetup(): WsfeSetup | null {
  if (holder.contadoriaWsfe !== undefined) return holder.contadoriaWsfe;
  const env = parseArcaEnv(process.env.ARCA_WSFE_ENV);
  if (!env) return null;
  const cred = arcaCredentials(env);
  const pv = Number(process.env[env === "PRODUCCION" ? "ARCA_PROD_PTO_VTA" : "ARCA_HOMO_PTO_VTA"]);
  if (!cred || !Number.isInteger(pv) || pv < 1 || pv > 99998) return null;
  const cuits = (process.env.ARCA_WSFE_CUITS || cred.cuit).split(",").map((c) => c.replace(/\D/g, "")).filter((c) => c.length === 11);
  const c = Number(process.env.ARCA_WSFE_CONCEPTO || 2);
  return { client: arcaWsfeClient(cred), pointOfSale: pv, cuits, concept: c === 1 || c === 3 ? c : 2 };
}

/** Configuración para un emisor: null si ese CUIT sigue en simulación. */
export function wsfeFor(cuit: string): WsfeSetup | null {
  const setup = wsfeSetup();
  return setup && setup.cuits.includes(cuit) ? setup : null;
}

/** Solo para pruebas automáticas (null = sin ARCA; undefined = la configurada). */
export function setWsfeForTests(setup: WsfeSetup | null | undefined) {
  holder.contadoriaWsfe = setup;
}
