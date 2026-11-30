// Diagnóstico de la conexión con ARCA, sin tocar la base: `npx tsx scripts/arca-diagnostico.ts [CUIT]`.
// 1. Consulta el estado del padrón (método dummy, sin credenciales).
// 2. Si hay certificado configurado (ARCA_HOMO_* o ARCA_PROD_* según ARCA_PADRON_ENV), pide el ticket al WSAA
//    y consulta el CUIT indicado (o el del propio certificado).
// Nunca imprime el token, la firma ni el contenido del certificado.
import { arcaCredentials, missingArcaConfig, parseArcaEnv, type ArcaEnv } from "../src/providers/arca/config";
import { getPersonaV2, padronDummy, PADRON_SERVICE } from "../src/providers/arca/padron-ws";
import { ArcaError, getTicket } from "../src/providers/arca/wsaa";

async function main() {
  const env: ArcaEnv = parseArcaEnv(process.env.ARCA_PADRON_ENV) ?? "HOMOLOGACION";
  const cred = arcaCredentials(env);
  const padronUrl = cred?.padronUrl ?? (env === "PRODUCCION" ? "https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5" : "https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5");
  console.log(`Ambiente: ${env}`);
  try {
    console.log("Padrón (dummy):", await padronDummy(padronUrl));
  } catch (err) {
    console.log("Padrón (dummy): sin respuesta →", err instanceof Error ? err.message : err);
  }
  if (!cred) {
    console.log(`Sin certificado configurado. Faltan: ${missingArcaConfig(env).join(", ")}`);
    return;
  }
  try {
    const ta = await getTicket(cred, PADRON_SERVICE);
    console.log(`WSAA: ticket de acceso OK para ${PADRON_SERVICE}, vence ${ta.expirationTime}`);
  } catch (err) {
    console.log("WSAA:", err instanceof ArcaError ? `${err.message} [${err.kind}${err.code ? ` ${err.code}` : ""}]` : err);
    return;
  }
  const cuit = (process.argv[2] ?? cred.cuit).replace(/\D/g, "");
  try {
    const p = await getPersonaV2(cred, cuit);
    console.log(JSON.stringify({ ...p, serverTime: p.serverTime }, null, 2));
  } catch (err) {
    console.log("getPersona_v2:", err instanceof ArcaError ? `${err.message} [${err.kind}${err.code ? ` ${err.code}` : ""}]` : err);
  }
}

main();
