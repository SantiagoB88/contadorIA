import path from "node:path";

// Configuración de ARCA, separada por ambiente. Todo sale de variables de entorno del servidor: el certificado y la
// clave privada son archivos fuera del repositorio (por ejemplo /etc/contadorsmart/arca/), nunca en la base ni en logs.
//
//   ARCA_PADRON_ENV        HOMOLOGACION | PRODUCCION | (vacío = sin consulta al padrón)
//   ARCA_HOMO_CUIT         CUIT dueño del certificado de homologación (11 números)
//   ARCA_HOMO_CERT         ruta al certificado .crt/.pem de homologación (emitido por WSASS)
//   ARCA_HOMO_KEY          ruta a la clave privada de ese certificado
//   ARCA_PROD_CUIT / ARCA_PROD_CERT / ARCA_PROD_KEY   lo mismo para producción
//   ARCA_TA_DIR            carpeta donde se guardan los tickets de acceso (por defecto, "ta" junto al certificado)
//   ARCA_OPENSSL           ruta a openssl si no está en el PATH (se usa para firmar el pedido al WSAA)
//
// Las URL tienen valores por defecto del manual oficial y se pueden reemplazar (ARCA_HOMO_WSAA_URL, etc.).

export type ArcaEnv = "HOMOLOGACION" | "PRODUCCION";

export type ArcaCredentials = {
  env: ArcaEnv;
  cuit: string;
  certPath: string;
  keyPath: string;
  taDir: string;
  wsaaUrl: string;
  padronUrl: string;
  wsfeUrl: string;
};

// WSAA: https://www.arca.gob.ar/ws/documentacion/wsaa.asp (los servidores siguen con dominio afip.gov.ar).
// Padrón: manual ws_sr_constancia_inscripcion V4.1 (marzo 2026), apartado 2.5. El manual ya muestra el dominio
// arca.gob.ar, pero el 30/11/2026 awshomo.arca.gob.ar no existía en DNS y awshomo.afip.gov.ar sí respondía.
const DEFAULTS: Record<ArcaEnv, { wsaa: string; padron: string; wsfe: string }> = {
  HOMOLOGACION: {
    wsaa: "https://wsaahomo.afip.gov.ar/ws/services/LoginCms",
    padron: "https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5",
    wsfe: "https://wswhomo.afip.gov.ar/wsfev1/service.asmx",
  },
  PRODUCCION: {
    wsaa: "https://wsaa.afip.gov.ar/ws/services/LoginCms",
    padron: "https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5",
    wsfe: "https://servicios1.afip.gov.ar/wsfev1/service.asmx",
  },
};

const PREFIX: Record<ArcaEnv, string> = { HOMOLOGACION: "ARCA_HOMO_", PRODUCCION: "ARCA_PROD_" };

export function parseArcaEnv(value: string | undefined): ArcaEnv | null {
  const v = (value ?? "").trim().toUpperCase();
  if (v === "HOMOLOGACION" || v === "HOMO") return "HOMOLOGACION";
  if (v === "PRODUCCION" || v === "PROD") return "PRODUCCION";
  return null;
}

/** Qué falta para usar ARCA en ese ambiente (nombres de variables, nunca valores). Vacío = completo. */
export function missingArcaConfig(env: ArcaEnv, source: Record<string, string | undefined> = process.env): string[] {
  const p = PREFIX[env];
  const missing: string[] = [];
  if (!/^\d{11}$/.test(source[`${p}CUIT`] ?? "")) missing.push(`${p}CUIT`);
  if (!source[`${p}CERT`]) missing.push(`${p}CERT`);
  if (!source[`${p}KEY`]) missing.push(`${p}KEY`);
  return missing;
}

/** Credenciales del ambiente, o null si falta algo. */
export function arcaCredentials(env: ArcaEnv, source: Record<string, string | undefined> = process.env): ArcaCredentials | null {
  if (missingArcaConfig(env, source).length) return null;
  const p = PREFIX[env];
  const certPath = source[`${p}CERT`]!;
  return {
    env,
    cuit: source[`${p}CUIT`]!,
    certPath,
    keyPath: source[`${p}KEY`]!,
    taDir: source.ARCA_TA_DIR ? path.join(source.ARCA_TA_DIR, env.toLowerCase()) : path.join(path.dirname(certPath), "ta"),
    wsaaUrl: source[`${p}WSAA_URL`] || DEFAULTS[env].wsaa,
    padronUrl: source[`${p}PADRON_URL`] || DEFAULTS[env].padron,
    wsfeUrl: source[`${p}WSFE_URL`] || DEFAULTS[env].wsfe,
  };
}

export const ENV_LABEL: Record<ArcaEnv, string> = { HOMOLOGACION: "ARCA (homologación, ambiente de prueba)", PRODUCCION: "ARCA" };
