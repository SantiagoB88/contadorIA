// Consultas de SOLO LECTURA a ARCA en PRODUCCIÓN, sin emitir nada y sin cambiar el ambiente de la app:
//   ARCA_PROD_CUIT=... ARCA_PROD_CERT=... ARCA_PROD_KEY=... npx tsx scripts/arca-produccion-consulta.ts [punto de venta]
// 1. Comprueba que el certificado corresponda a la clave y muestra a quién se emitió y hasta cuándo vale.
// 2. Pide el ticket de acceso al WSAA de producción para "wsfe".
// 3. FEParamGetPtosVenta (puntos de venta habilitados para web services).
// 4. FECompUltimoAutorizado de Factura C (tipo 11) para el punto de venta indicado (por defecto 1).
// Nunca imprime el token, la firma, el certificado ni la clave.
import { execFileSync } from "node:child_process";
import { arcaCredentials, missingArcaConfig } from "../src/providers/arca/config";
import { ArcaError, getTicket } from "../src/providers/arca/wsaa";
import { arcaWsfeClient, CBTE_FACTURA_C, pointsOfSale, WSFE_SERVICE, wsfeDummy } from "../src/providers/arca/wsfe";

const describe = (err: unknown) => (err instanceof ArcaError ? `${err.message} [${err.kind}${err.code ? ` ${err.code}` : ""}]` : err instanceof Error ? err.message : String(err));
const openssl = process.env.ARCA_OPENSSL || "openssl";
const run = (args: string[]) => execFileSync(openssl, args, { encoding: "utf8" }).trim();

async function main() {
  const cred = arcaCredentials("PRODUCCION");
  if (!cred) return console.log(`Falta configurar: ${missingArcaConfig("PRODUCCION").join(", ")}`);
  const pv = Number(process.argv[2] ?? 1);
  console.log(`Ambiente: PRODUCCION · WSAA ${new URL(cred.wsaaUrl).host} · WSFE ${new URL(cred.wsfeUrl).host} · CUIT ${cred.cuit}`);

  // 1. Certificado ↔ clave
  try {
    const certMod = run(["x509", "-in", cred.certPath, "-noout", "-modulus"]);
    const keyMod = run(["rsa", "-in", cred.keyPath, "-noout", "-modulus"]);
    console.log(run(["x509", "-in", cred.certPath, "-noout", "-subject", "-issuer", "-startdate", "-enddate"]));
    console.log(certMod === keyMod ? "Certificado y clave: CORRESPONDEN" : "Certificado y clave: NO CORRESPONDEN (el certificado no es de esta clave)");
    if (certMod !== keyMod) return;
  } catch (err) {
    return console.log("No se pudo leer el certificado o la clave:", describe(err));
  }

  // 2. Servicio y ticket
  try {
    console.log("WSFEv1 (FEDummy):", await wsfeDummy(cred.wsfeUrl));
  } catch (err) {
    console.log("WSFEv1 (FEDummy): sin respuesta →", describe(err));
  }
  try {
    const ta = await getTicket(cred, WSFE_SERVICE);
    console.log(`WSAA: ticket de acceso OK para ${WSFE_SERVICE}, vence ${ta.expirationTime}`);
  } catch (err) {
    return console.log("WSAA:", describe(err));
  }

  // 3. Puntos de venta
  try {
    const { points, errors } = await pointsOfSale(cred, cred.cuit);
    console.log("FEParamGetPtosVenta:", JSON.stringify({ points, errors }, null, 2));
  } catch (err) {
    console.log("FEParamGetPtosVenta: CONSULTA FALLIDA →", describe(err));
  }

  // 4. Último autorizado
  try {
    const n = await arcaWsfeClient(cred).lastAuthorized(cred.cuit, pv, CBTE_FACTURA_C);
    console.log(`FECompUltimoAutorizado: CUIT ${cred.cuit}, punto de venta ${pv}, Factura C (11): último autorizado = ${n}`);
  } catch (err) {
    console.log(`FECompUltimoAutorizado (punto de venta ${pv}): CONSULTA FALLIDA →`, describe(err));
  }
}

main();
