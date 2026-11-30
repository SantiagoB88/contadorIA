// Diagnóstico de la conexión con ARCA, sin tocar la base: `npx tsx scripts/arca-diagnostico.ts [CUIT]`.
// 1. Estado del padrón y de WSFEv1 (métodos dummy, sin credenciales).
// 2. Si hay certificado configurado (ARCA_HOMO_* o ARCA_PROD_* según ARCA_PADRON_ENV), pide el ticket al WSAA
//    y consulta el CUIT indicado (o el del propio certificado) en el padrón.
// 3. Si la factura con ARCA está configurada (ARCA_WSFE_ENV), consulta el último Factura C autorizada de cada emisor.
// Nunca imprime el token, la firma ni el contenido del certificado.
import { arcaCredentials, missingArcaConfig, parseArcaEnv, type ArcaEnv } from "../src/providers/arca/config";
import { getPersonaV2, padronDummy, PADRON_SERVICE } from "../src/providers/arca/padron-ws";
import { ArcaError, getTicket } from "../src/providers/arca/wsaa";
import { CBTE_FACTURA_C, wsfeDummy } from "../src/providers/arca/wsfe";
import { wsfeSetup } from "../src/providers/arca/wsfe-setup";

const describe = (err: unknown) => (err instanceof ArcaError ? `${err.message} [${err.kind}${err.code ? ` ${err.code}` : ""}]` : err instanceof Error ? err.message : String(err));

async function main() {
  const env: ArcaEnv = parseArcaEnv(process.env.ARCA_PADRON_ENV) ?? parseArcaEnv(process.env.ARCA_WSFE_ENV) ?? "HOMOLOGACION";
  const cred = arcaCredentials(env);
  const prod = env === "PRODUCCION";
  const padronUrl = cred?.padronUrl ?? (prod ? "https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5" : "https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5");
  const wsfeUrl = cred?.wsfeUrl ?? (prod ? "https://servicios1.afip.gov.ar/wsfev1/service.asmx" : "https://wswhomo.afip.gov.ar/wsfev1/service.asmx");
  console.log(`Ambiente: ${env}`);
  try {
    console.log("Padrón (dummy):", await padronDummy(padronUrl));
  } catch (err) {
    console.log("Padrón (dummy): sin respuesta →", describe(err));
  }
  try {
    console.log("WSFEv1 (FEDummy):", await wsfeDummy(wsfeUrl));
  } catch (err) {
    console.log("WSFEv1 (FEDummy): sin respuesta →", describe(err));
  }
  if (!cred) {
    console.log(`Sin certificado configurado. Faltan: ${missingArcaConfig(env).join(", ")}`);
    return;
  }
  try {
    const ta = await getTicket(cred, PADRON_SERVICE);
    console.log(`WSAA: ticket de acceso OK para ${PADRON_SERVICE}, vence ${ta.expirationTime}`);
    const cuit = (process.argv[2] ?? cred.cuit).replace(/\D/g, "");
    const p = await getPersonaV2(cred, cuit);
    console.log(JSON.stringify(p, null, 2));
  } catch (err) {
    console.log("Padrón:", describe(err));
  }
  const fe = wsfeSetup();
  if (!fe) {
    console.log("Factura C con ARCA: no configurada (ARCA_WSFE_ENV y ARCA_HOMO_PTO_VTA / ARCA_PROD_PTO_VTA).");
    return;
  }
  for (const emitter of fe.cuits) {
    try {
      const n = await fe.client.lastAuthorized(emitter, fe.pointOfSale, CBTE_FACTURA_C);
      console.log(`WSFEv1: CUIT ${emitter}, punto de venta ${fe.pointOfSale}: última Factura C autorizada = ${n}`);
    } catch (err) {
      console.log(`WSFEv1: CUIT ${emitter}:`, describe(err));
    }
  }
}

main();
