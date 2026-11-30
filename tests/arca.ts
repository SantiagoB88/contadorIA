// Pruebas sin base ni red del cliente de ARCA (WSAA y padrón): `npx tsx tests/arca.ts` (también corre en `npm run verify`).
// Usan respuestas armadas a partir de los ejemplos del manual oficial ws_sr_constancia_inscripcion V4.1.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseXml, find, childText } from "@/providers/arca/xml";
import { buildTra, isoAR, soapFault, signTra, ArcaError } from "@/providers/arca/wsaa";
import { arcaPeriod, parsePersona, taxConditionOf } from "@/providers/arca/padron-ws";
import { arcaCredentials, missingArcaConfig } from "@/providers/arca/config";
import { classifyPersona, PADRON_STATUS } from "@/modules/fiscal/padron";
import { withArcaMonth, parseStartDate } from "@/modules/taxpayers/start-date";
import { parseCaeResponse } from "@/providers/arca/wsfe";
import { arcaQrData, arcaQrUrl, qrMatrix } from "@/modules/billing/arca-qr";

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

const envelope = (inner: string) =>
  `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns2:getPersona_v2Response xmlns:ns2="http://a5.soap.ws.server.puc.sr/"><personaReturn>${inner}<metadata><fechaHora>2026-11-30T10:15:00.000-03:00</fechaHora><servidor>prueba</servidor></metadata></personaReturn></ns2:getPersona_v2Response></soap:Body></soap:Envelope>`;

// Ejemplo del manual (persona 27015942210): monotributo categoría B desde 04/2018, alta 03/2018.
const MONOTRIBUTISTA = envelope(`
  <datosGenerales><apellido>INTENTAR</apellido><estadoClave>ACTIVO</estadoClave><idPersona>27015942210</idPersona><mesCierre>12</mesCierre><nombre>JAZMIN</nombre><tipoClave>CUIT</tipoClave><tipoPersona>FISICA</tipoPersona></datosGenerales>
  <datosMonotributo>
    <actividadMonotributista><descripcionActividad>PREST. DE SERVICIO O LOCACI&#211;N</descripcionActividad><idActividad>8</idActividad><nomenclador>1</nomenclador><orden>0</orden><periodo>201803</periodo></actividadMonotributista>
    <categoriaMonotributo><descripcionCategoria>B LOCACIONES DE SERVICIO</descripcionCategoria><idCategoria>36</idCategoria><idImpuesto>20</idImpuesto><periodo>201804</periodo></categoriaMonotributo>
    <impuesto><descripcionImpuesto>MONOTRIBUTO</descripcionImpuesto><estadoImpuesto>AC</estadoImpuesto><idImpuesto>20</idImpuesto><motivo>Recategorizaci&#243;n</motivo><periodo>201803</periodo></impuesto>
  </datosMonotributo>
  <datosRegimenGeneral><impuesto><descripcionImpuesto>EMPLEADOR-APORTES SEG. SOCIAL</descripcionImpuesto><estadoImpuesto>AC</estadoImpuesto><idImpuesto>301</idImpuesto><periodo>200004</periodo></impuesto></datosRegimenGeneral>`);

// Ejemplo del manual (persona 20164755100): régimen general (Ganancias e IVA), sin monotributo.
const REGIMEN_GENERAL = envelope(`
  <datosGenerales><apellido>SKIOGEK OGIUPE</apellido><estadoClave>ACTIVO</estadoClave><idPersona>20164755100</idPersona><nombre>OGIEK KPSGR</nombre><tipoPersona>FISICA</tipoPersona></datosGenerales>
  <datosRegimenGeneral>
    <actividad><descripcionActividad>CULTIVO DE CEREALES N.C.P., EXCEPTO LOS DE USO FORRAJERO</descripcionActividad><idActividad>11119</idActividad><nomenclador>883</nomenclador><orden>1</orden><periodo>201311</periodo></actividad>
    <impuesto><descripcionImpuesto>GANANCIAS PERSONAS FISICAS</descripcionImpuesto><estadoImpuesto>AC</estadoImpuesto><idImpuesto>11</idImpuesto><periodo>199203</periodo></impuesto>
    <impuesto><descripcionImpuesto>IVA</descripcionImpuesto><estadoImpuesto>AC</estadoImpuesto><idImpuesto>30</idImpuesto><periodo>199911</periodo></impuesto>
  </datosRegimenGeneral>`);

const NO_EXISTE = envelope(`<errorConstancia><error>No existe persona con ese Id</error><idPersona>12345678901</idPersona></errorConstancia>`);
const SIN_CATEGORIA = envelope(`
  <datosGenerales><apellido>PRUEBA</apellido><nombre>UNO</nombre><idPersona>20111111112</idPersona><tipoPersona>FISICA</tipoPersona></datosGenerales>
  <datosMonotributo><impuesto><idImpuesto>20</idImpuesto><periodo>202401</periodo></impuesto></datosMonotributo>
  <errorMonotributo><error>Datos de monotributo incompletos- no posee categoría.</error><mensaje>No cumple con las condiciones para enviar datos monotributo</mensaje></errorMonotributo>`);
const BLOQUEADA = envelope(`
  <datosGenerales><apellido>PRUEBA</apellido><nombre>DOS</nombre><idPersona>20111111112</idPersona></datosGenerales>
  <errorConstancia><error>Tu Constancia se encuentra bloqueada.</error><idPersona>20111111112</idPersona></errorConstancia>`);

async function main() {
  console.log("ARCA: lectura de XML, WSAA y padrón");

  await check("XML: espacios de nombres, entidades, CDATA y texto escapado (loginCmsReturn)", () => {
    const ta = `<?xml version="1.0" encoding="UTF-8"?><loginTicketResponse version="1.0"><header><expirationTime>2026-11-30T22:00:00.000-03:00</expirationTime></header><credentials><token>PD94bWw+</token><sign>abc=</sign></credentials></loginTicketResponse>`;
    const escaped = ta.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const doc = parseXml(`<soapenv:Envelope xmlns:soapenv="x"><soapenv:Body><ns1:loginCmsResponse xmlns:ns1="y"><loginCmsReturn>${escaped}</loginCmsReturn></ns1:loginCmsResponse></soapenv:Body></soapenv:Envelope>`);
    const inner = parseXml(find(doc, "loginCmsReturn")!.text);
    assert.equal(childText(find(inner, "credentials"), "token"), "PD94bWw+");
    assert.equal(childText(parseXml("<a><b><![CDATA[x < y]]></b></a>").children[0], "b"), "x < y");
    assert.throws(() => parseXml("<a><b></a>"));
  });

  await check("SOAP Fault: código sin prefijo y mensaje (tal como responde el padrón de homologación)", () => {
    const f = soapFault(`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault><faultcode>soap:Server</faultcode><faultstring>Token malformado</faultstring></soap:Fault></soap:Body></soap:Envelope>`);
    assert.deepEqual(f, { code: "Server", message: "Token malformado" });
    assert.equal(soapFault(MONOTRIBUTISTA), null);
  });

  await check("TRA del WSAA: versión 1.0, servicio, horario de Argentina y ventana de ±10 minutos", () => {
    const now = new Date("2026-11-30T13:00:00Z");
    const tra = buildTra("ws_sr_constancia_inscripcion", now, 1234);
    assert.match(tra, /<loginTicketRequest version="1\.0">/);
    assert.match(tra, /<uniqueId>1234<\/uniqueId>/);
    assert.match(tra, /<generationTime>2026-11-30T09:50:00-03:00<\/generationTime>/);
    assert.match(tra, /<expirationTime>2026-11-30T10:10:00-03:00<\/expirationTime>/);
    assert.match(tra, /<service>ws_sr_constancia_inscripcion<\/service>/);
    assert.equal(isoAR(now), "2026-11-30T10:00:00-03:00");
  });

  await check("firma CMS con openssl: el TRA queda firmado y se puede verificar; sin clave da un error de configuración sin rutas", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "arca-prueba-"));
    try {
      const key = path.join(dir, "k.key");
      const crt = path.join(dir, "c.crt");
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "1", "-subj", "/CN=prueba/serialNumber=CUIT 20000000001"], { stdio: "ignore" });
      const tra = buildTra("wsfe");
      const cms = await signTra(tra, crt, key);
      const der = path.join(dir, "tra.cms");
      writeFileSync(der, cms);
      const out = execFileSync("openssl", ["cms", "-verify", "-in", der, "-inform", "DER", "-noverify"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
      assert.equal(out, tra);
      await assert.rejects(signTra(tra, crt, path.join(dir, "no-existe.key")), (err: unknown) => {
        assert.ok(err instanceof ArcaError && err.kind === "CONFIG");
        assert.ok(!(err as Error).message.includes(dir), "el mensaje no debe incluir rutas");
        return true;
      });
      assert.ok(!readFileSync(crt, "utf8").includes("PRIVATE KEY"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("configuración separada por ambiente: faltantes por nombre y carpeta de tickets", () => {
    assert.deepEqual(missingArcaConfig("HOMOLOGACION", {}), ["ARCA_HOMO_CUIT", "ARCA_HOMO_CERT", "ARCA_HOMO_KEY"]);
    const env = { ARCA_HOMO_CUIT: "20111111112", ARCA_HOMO_CERT: "/etc/contadoria/arca/homo.crt", ARCA_HOMO_KEY: "/etc/contadoria/arca/homo.key" };
    const cred = arcaCredentials("HOMOLOGACION", env)!;
    assert.equal(cred.wsaaUrl, "https://wsaahomo.afip.gov.ar/ws/services/LoginCms");
    assert.match(cred.padronUrl, /awshomo/);
    assert.equal(arcaCredentials("PRODUCCION", env), null); // las variables de homologación no sirven para producción
    assert.equal(cred.taDir.replace(/\\/g, "/"), "/etc/contadoria/arca/ta");
  });

  await check("constancia de monotributista (ejemplo del manual): categoría B, alta 03/2018, actividad", () => {
    const p = parsePersona(MONOTRIBUTISTA, "27015942210");
    assert.equal(p.name, "INTENTAR JAZMIN");
    assert.equal(p.monotributo?.category, "B");
    assert.equal(p.monotributo?.categorySince, "2018-04");
    assert.equal(p.monotributo?.since, "2018-03");
    assert.equal(p.monotributo?.activity, "PREST. DE SERVICIO O LOCACIÓN");
    assert.equal(taxConditionOf(p), "MONOTRIBUTO");
    assert.deepEqual(classifyPersona(p), { status: PADRON_STATUS.VERIFICADO, detail: null });
  });

  await check("los cuatro resultados: régimen general y CUIT inexistente → sin monotributo; sin categoría o bloqueada → incompleta", () => {
    const general = parsePersona(REGIMEN_GENERAL, "20164755100");
    assert.equal(taxConditionOf(general), "RESPONSABLE_INSCRIPTO");
    assert.equal(general.activities[0], "CULTIVO DE CEREALES N.C.P., EXCEPTO LOS DE USO FORRAJERO");
    const g = classifyPersona(general);
    assert.equal(g.status, PADRON_STATUS.SIN_MONOTRIBUTO);
    assert.match(g.detail!, /régimen general/);
    assert.equal(classifyPersona(parsePersona(NO_EXISTE, "12345678901")).status, PADRON_STATUS.SIN_MONOTRIBUTO);
    const incompleta = classifyPersona(parsePersona(SIN_CATEGORIA, "20111111112"));
    assert.equal(incompleta.status, PADRON_STATUS.INCOMPLETO);
    assert.match(incompleta.detail!, /no posee categoría/);
    assert.equal(classifyPersona(parsePersona(BLOQUEADA, "20111111112")).status, PADRON_STATUS.INCOMPLETO);
  });

  await check("períodos de ARCA: AAAAMM → AAAA-MM; el día de inicio se pide y se completa con ese mes", () => {
    assert.equal(arcaPeriod("201803"), "2018-03");
    assert.equal(arcaPeriod("20180315"), "2018-03-15");
    assert.equal(arcaPeriod("201813"), null);
    assert.equal(parseStartDate(withArcaMonth("7", "2018-03")), "2018-03-07");
    assert.equal(parseStartDate(withArcaMonth("31", "2018-02")), null); // no existe
    assert.equal(parseStartDate(withArcaMonth("15/04/2018", "2018-03")), "2018-04-15"); // fecha completa: se respeta
    assert.equal(withArcaMonth("7", null), "7");
  });

  await check("WSFEv1: respuesta aprobada con CAE y vencimiento; rechazo con errores y observaciones", () => {
    const wrap = (inner: string) =>
      `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><FECAESolicitarResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECAESolicitarResult>${inner}</FECAESolicitarResult></FECAESolicitarResponse></soap:Body></soap:Envelope>`;
    const ok = parseCaeResponse(
      wrap("<FeCabResp><Cuit>20111111112</Cuit><PtoVta>3</PtoVta><CbteTipo>11</CbteTipo><Resultado>A</Resultado></FeCabResp><FeDetResp><FECAEDetResponse><Concepto>2</Concepto><CbteDesde>7</CbteDesde><CbteHasta>7</CbteHasta><Resultado>A</Resultado><CAE>75123456789012</CAE><CAEFchVto>20261210</CAEFchVto></FECAEDetResponse></FeDetResp>"),
    );
    assert.deepEqual(ok, { result: "A", cae: "75123456789012", caeDueDate: "2026-12-10", observations: [] });
    const bad = parseCaeResponse(
      wrap("<FeCabResp><Resultado>R</Resultado></FeCabResp><FeDetResp><FECAEDetResponse><Resultado>R</Resultado><Observaciones><Obs><Code>10015</Code><Msg>Documento invalido</Msg></Obs></Observaciones></FECAEDetResponse></FeDetResp><Errors><Err><Code>10016</Code><Msg>Numero fuera de orden</Msg></Err></Errors>"),
    );
    assert.ok(bad.result !== "A" && bad.errors[0].code === "10016" && bad.observations[0].code === "10015");
  });

  await check("QR de ARCA (RG 4892): JSON versión 1 en base64, importe con centavos, receptor solo si está identificado", () => {
    const base = {
      issueDate: "2026-11-30",
      pointOfSale: 3,
      number: 7,
      amountCents: 1234505n,
      recipientDocType: "DNI",
      recipientDocNumber: "30.123.456",
      cae: "75123456789012",
      taxpayer: { cuit: "20111111112" },
    };
    const url = arcaQrUrl(base)!;
    assert.ok(url.startsWith("https://www.afip.gob.ar/fe/qr/?p="));
    const json = JSON.parse(Buffer.from(url.split("?p=")[1], "base64").toString("utf8"));
    assert.deepEqual(json, {
      ver: 1,
      fecha: "2026-11-30",
      cuit: 20111111112,
      ptoVta: 3,
      tipoCmp: 11,
      nroCmp: 7,
      importe: 12345.05,
      moneda: "PES",
      ctz: 1,
      tipoDocRec: 96,
      nroDocRec: 30123456,
      tipoCodAut: "E",
      codAut: 75123456789012,
    });
    const anon = arcaQrData({ ...base, recipientDocType: "SIN_IDENTIFICAR", recipientDocNumber: null })!;
    assert.ok(!("tipoDocRec" in anon) && !("nroDocRec" in anon));
    assert.equal(arcaQrData({ ...base, cae: null }), null, "sin CAE no hay QR");
    assert.equal(arcaQrData({ ...base, number: null }), null, "sin número no hay QR");
    const m = qrMatrix(url);
    assert.ok(m.length >= 21 && m.every((row) => row.length === m.length));
  });

  console.log(`\n${passed} verificaciones de ARCA OK`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
