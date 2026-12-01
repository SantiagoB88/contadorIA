// Consulta de solo lectura de un comprobante en WSFEv1 (FECompConsultar), sin tocar la base ni emitir nada:
//   npx tsx scripts/arca-consultar-comprobante.ts <CUIT> <tipo> <punto de venta> <número> [fecha YYYY-MM-DD] [total] [CAE] [vto CAE YYYY-MM-DD]
//   tipo: 11 Factura C · 13 Nota de crédito C
// Usa la configuración de ARCA_WSFE_ENV (el mismo certificado que la app). Si se pasan los datos del PDF, arma la
// tabla "Dato / PDF / ARCA / Coincide". Nunca imprime el token, la firma ni el certificado.
import { arcaCredentials, parseArcaEnv } from "../src/providers/arca/config";
import { ArcaError } from "../src/providers/arca/wsaa";
import { arcaWsfeClient } from "../src/providers/arca/wsfe";

const [cuitArg, typeArg, pvArg, numArg, dateArg, totalArg, caeArg, dueArg] = process.argv.slice(2);

function cents(text: string | undefined): bigint | null {
  if (!text) return null;
  const clean = text.replace(/[$\s]/g, "");
  // Admite "10000", "10000.00" y "10.000,00".
  const normalized = clean.includes(",") ? clean.replace(/\./g, "").replace(",", ".") : clean;
  const [i, d = ""] = normalized.split(".");
  if (!/^\d+$/.test(i) || !/^\d{0,2}$/.test(d)) return null;
  return BigInt(i) * 100n + BigInt((d + "00").slice(0, 2));
}
const money = (c: bigint | null) => (c === null ? "-" : `$ ${(c / 100n).toLocaleString("es-AR")},${String(c % 100n).padStart(2, "0")}`);

async function main() {
  const env = parseArcaEnv(process.env.ARCA_WSFE_ENV);
  if (!env) return console.log("ARCA_WSFE_ENV no está configurado: no hay a quién consultar.");
  const cred = arcaCredentials(env);
  if (!cred) return console.log(`Falta el certificado de ${env}.`);
  const cuit = (cuitArg ?? "").replace(/\D/g, "");
  const type = Number(typeArg);
  const pv = Number(pvArg);
  const nro = Number(numArg);
  if (cuit.length !== 11 || !Number.isInteger(type) || !Number.isInteger(pv) || !Number.isInteger(nro)) {
    return console.log("Uso: <CUIT> <tipo 11|13> <punto de venta> <número> [fecha] [total] [CAE] [vto CAE]");
  }
  console.log(`Ambiente: ${env} · host: ${new URL(cred.wsfeUrl).host} · método: FECompConsultar (solo lectura)`);
  let found;
  try {
    found = await arcaWsfeClient(cred).consult(cuit, pv, type, nro);
  } catch (err) {
    const detail = err instanceof ArcaError ? `${err.message} [${err.kind}${err.code ? ` ${err.code}` : ""}]` : err instanceof Error ? err.message : String(err);
    console.log(`CONSULTA FALLIDA (no se sabe si el comprobante existe): ${detail}`);
    process.exitCode = 2;
    return;
  }
  if (!found) {
    console.log(`ARCA INFORMA QUE NO EXISTE: tipo ${type}, punto de venta ${pv}, número ${nro} para el CUIT ${cuit} (error 602).`);
    process.exitCode = 1;
    return;
  }
  const rows: [string, string, string][] = [
    ["CUIT emisor", cuit, cuit],
    ["Tipo", String(type), String(type)],
    ["Punto de venta", String(pv), String(pv)],
    ["Número", String(nro), String(found.number)],
    ["Fecha", dateArg ?? "-", found.date],
    ["Importe total", money(cents(totalArg)), money(found.totalCents)],
    ["CAE", caeArg ?? "-", found.cae ?? "-"],
    ["Vencimiento CAE", dueArg ?? "-", found.caeDueDate ?? "-"],
    ["Resultado", "-", found.result ?? "-"],
    ["Documento receptor", "-", found.docNumber || "-"],
  ];
  console.log("Dato | PDF | ARCA | Coincide");
  for (const [k, pdf, arca] of rows) console.log(`${k} | ${pdf} | ${arca} | ${pdf === "-" ? "(sin dato del PDF)" : pdf === arca ? "SÍ" : "NO"}`);
}

main();
