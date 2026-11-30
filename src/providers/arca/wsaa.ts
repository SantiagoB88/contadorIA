import { spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomInt } from "node:crypto";
import type { ArcaCredentials } from "./config";
import { childText, escapeXml, find, parseXml } from "./xml";

// WSAA (Web Service de Autenticación y Autorización de ARCA). Especificación técnica 1.2.2:
// 1. se arma el TRA (loginTicketRequest) con el servicio pedido;
// 2. se firma como CMS con el certificado y la clave privada del CUIT autorizado (acá, con openssl);
// 3. se manda en Base64 a LoginCms y se recibe el TA (token y sign), que dura unas 12 horas.
// ARCA rechaza pedir otro TA mientras haya uno válido ("coe.alreadyAuthenticated"), así que el TA se guarda en un
// archivo del servidor (ARCA_TA_DIR, permisos 600) y se reutiliza hasta 10 minutos antes de vencer.
// La clave privada nunca se lee desde este proceso: se le pasa la ruta a openssl. Nada de esto va a los logs.

export type AccessTicket = { token: string; sign: string; expirationTime: string; generationTime: string };

export class ArcaError extends Error {
  /** TECNICO: red, caída o respuesta ilegible (se puede reintentar). CONFIG: certificado, permisos o relación. */
  constructor(
    message: string,
    readonly kind: "TECNICO" | "CONFIG",
    readonly code?: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 20_000;
const RENEW_BEFORE_MS = 10 * 60_000;

/** Fecha ISO con el desplazamiento de Argentina (-03:00), como pide el WSAA. */
export function isoAR(date: Date): string {
  const ar = new Date(date.getTime() - 3 * 3600_000);
  return `${ar.toISOString().slice(0, 19)}-03:00`;
}

export function buildTra(service: string, now = new Date(), uniqueId = randomInt(1, 2 ** 31)): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<loginTicketRequest version="1.0">',
    "<header>",
    `<uniqueId>${uniqueId}</uniqueId>`,
    `<generationTime>${isoAR(new Date(now.getTime() - 10 * 60_000))}</generationTime>`,
    `<expirationTime>${isoAR(new Date(now.getTime() + 10 * 60_000))}</expirationTime>`,
    "</header>",
    `<service>${escapeXml(service)}</service>`,
    "</loginTicketRequest>",
  ].join("");
}

/** Firma el TRA como CMS (DER) con openssl. El TRA va por la entrada estándar: no queda en disco. */
export function signTra(tra: string, certPath: string, keyPath: string): Promise<Buffer> {
  const bin = process.env.ARCA_OPENSSL || "openssl";
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["cms", "-sign", "-signer", certPath, "-inkey", keyPath, "-nodetach", "-outform", "DER", "-binary"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", () => reject(new ArcaError("No se encontró openssl en el servidor (ARCA_OPENSSL).", "CONFIG", "openssl")));
    child.on("close", (code) => {
      if (code === 0 && out.length) return resolve(Buffer.concat(out));
      // Se informa solo el tipo de problema: el texto de openssl puede incluir rutas.
      const hint = /no such file|could not open|unable to load|bad decrypt|No such/i.test(err)
        ? "no se pudo leer el certificado o la clave privada (revisá rutas y permisos)"
        : /key values mismatch|does not match/i.test(err)
          ? "la clave privada no corresponde al certificado"
          : "openssl no pudo firmar el pedido";
      reject(new ArcaError(`No se pudo firmar el pedido al WSAA: ${hint}.`, "CONFIG", "firma"));
    });
    child.stdin.end(tra);
  });
}

export async function postSoap(url: string, body: string, soapAction: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: soapAction },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ArcaError("ARCA no respondió (sin conexión o demora).", "TECNICO", "red");
  }
  const text = await res.text();
  if (!res.ok && !/Fault/i.test(text)) throw new ArcaError(`ARCA respondió con un error HTTP ${res.status}.`, "TECNICO", `http.${res.status}`);
  return text;
}

/** Si la respuesta es un SOAP Fault, devuelve código y texto. */
export function soapFault(xml: string): { code: string; message: string } | null {
  const doc = parseXml(xml);
  const fault = find(doc, "Fault");
  if (!fault) return null;
  return { code: (childText(fault, "faultcode") ?? "").replace(/^.*:/, ""), message: childText(fault, "faultstring") ?? "" };
}

// Códigos del WSAA que dependen de la configuración (certificado, relación, reloj) y no se arreglan reintentando.
const CONFIG_CODES = /^(coe\.notAuthorized|cms\.|xml\.|wsn\.|ns1:cms|ns1:coe)/;

export async function requestTicket(cred: ArcaCredentials, service: string): Promise<AccessTicket> {
  const cms = await signTra(buildTra(service), cred.certPath, cred.keyPath);
  const envelope =
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsaa="http://wsaa.view.sua.dvadac.desein.afip.gov">' +
    `<soapenv:Header/><soapenv:Body><wsaa:loginCms><wsaa:in0>${cms.toString("base64")}</wsaa:in0></wsaa:loginCms></soapenv:Body></soapenv:Envelope>`;
  const xml = await postSoap(cred.wsaaUrl, envelope, "");
  let fault: { code: string; message: string } | null;
  try {
    fault = soapFault(xml);
  } catch {
    throw new ArcaError("La respuesta del WSAA no se pudo leer.", "TECNICO", "xml");
  }
  if (fault) {
    if (fault.code === "coe.alreadyAuthenticated") {
      throw new ArcaError(
        "ARCA ya entregó un ticket de acceso para este servicio y no quedó guardado en el servidor. Hay que esperar a que venza (hasta 12 horas) o revisar ARCA_TA_DIR.",
        "CONFIG",
        fault.code,
      );
    }
    throw new ArcaError(`El WSAA rechazó el pedido (${fault.code}): ${fault.message}`, CONFIG_CODES.test(fault.code) ? "CONFIG" : "TECNICO", fault.code);
  }
  // loginCmsReturn trae el LoginTicketResponse como texto XML escapado.
  const inner = find(parseXml(xml), "loginCmsReturn")?.text;
  if (!inner) throw new ArcaError("El WSAA respondió sin ticket de acceso.", "TECNICO", "sin-ta");
  const ta = parseXml(inner);
  const token = childText(find(ta, "credentials"), "token");
  const sign = childText(find(ta, "credentials"), "sign");
  const header = find(ta, "header");
  const expirationTime = childText(header, "expirationTime");
  const generationTime = childText(header, "generationTime");
  if (!token || !sign || !expirationTime || !generationTime) throw new ArcaError("El ticket del WSAA vino incompleto.", "TECNICO", "ta-incompleto");
  return { token, sign, expirationTime, generationTime };
}

const fileFor = (cred: ArcaCredentials, service: string) => path.join(cred.taDir, `${cred.cuit}-${service.replace(/[^\w.-]/g, "_")}.json`);
const usable = (ta: AccessTicket | null, now = Date.now()) => !!ta && new Date(ta.expirationTime).getTime() - RENEW_BEFORE_MS > now;

async function readCached(file: string): Promise<AccessTicket | null> {
  try {
    const ta = JSON.parse(await readFile(file, "utf8")) as AccessTicket;
    return ta.token && ta.sign && ta.expirationTime ? ta : null;
  } catch {
    return null;
  }
}

async function writeCached(file: string, ta: AccessTicket) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(ta), { mode: 0o600 });
  await rename(tmp, file);
}

const inFlight = new Map<string, Promise<AccessTicket>>();
const memory = new Map<string, AccessTicket>();

/** TA vigente para el servicio: memoria → archivo → WSAA. Dos pedidos simultáneos comparten el mismo pedido. */
export async function getTicket(cred: ArcaCredentials, service: string): Promise<AccessTicket> {
  const file = fileFor(cred, service);
  const cached = memory.get(file) ?? null;
  if (usable(cached)) return cached!;
  const pending = inFlight.get(file);
  if (pending) return pending;
  const job = (async () => {
    const stored = await readCached(file);
    if (usable(stored)) {
      memory.set(file, stored!);
      return stored!;
    }
    const fresh = await requestTicket(cred, service);
    await writeCached(file, fresh);
    memory.set(file, fresh);
    return fresh;
  })().finally(() => inFlight.delete(file));
  inFlight.set(file, job);
  return job;
}
