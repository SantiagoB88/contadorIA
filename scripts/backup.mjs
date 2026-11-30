// `npm run backup`: copia de seguridad de la base y de los archivos subidos, verificada.
// En el VPS la corre todos los días el timer de systemd (deploy/contadorsmart-backup.timer); también se puede correr a mano.
//
// - Base: `VACUUM INTO` hace una copia consistente aunque la app esté funcionando (no hace falta detenerla).
// - Archivos: la carpeta storage/ completa en un .tar.gz.
// - Cada copia va en su propia carpeta (AAAA-MM-DD-HHMM, hora de Argentina) dentro de BACKUP_DIR, con permisos solo
//   para el dueño, y se verifica: integridad de SQLite, que tenga el estudio y que el .tar.gz se pueda leer.
// - Se conservan las últimas BACKUP_KEEP copias (por defecto 14); solo se borran carpetas creadas por este script.
//
// Variables: DATA_DIR (/var/lib/contadorsmart), DATABASE_URL y STORAGE_DIR (si no, las de DATA_DIR),
// BACKUP_DIR (/var/backups/contadorsmart), BACKUP_KEEP (14).
// Importante: una copia en el mismo VPS no protege si se pierde el VPS. Ver docs/copias-de-seguridad.md.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const dataDir = process.env.DATA_DIR || "/var/lib/contadorsmart";
const dbUrl = process.env.DATABASE_URL || `file:${path.join(dataDir, "contadorsmart.db").split("\\").join("/")}`;
const storageDir = process.env.STORAGE_DIR || path.join(dataDir, "storage");
const backupDir = path.resolve(process.env.BACKUP_DIR || "/var/backups/contadorsmart");
const keep = Math.max(1, Number.parseInt(process.env.BACKUP_KEEP || "14", 10) || 14);
const NAME = /^\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?$/; // solo estas carpetas se rotan

const log = (msg) => console.log(`[respaldo] ${msg}`);
const fail = (msg) => {
  console.error(`[respaldo] ERROR: ${msg}`);
  process.exit(1);
};

if (!dbUrl.startsWith("file:")) fail("DATABASE_URL no es una base SQLite (file:...).");
const dbPath = path.resolve(dbUrl.slice("file:".length));
if (!existsSync(dbPath)) fail(`no existe la base ${dbPath}.`);

// Nombre con la hora de Argentina (el VPS suele estar en UTC).
const parts = Object.fromEntries(
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(new Date())
    .map((p) => [p.type, p.value]),
);
const base = `${parts.year}-${parts.month}-${parts.day}-${parts.hour}${parts.minute}`;
mkdirSync(backupDir, { recursive: true, mode: 0o700 });
let name = base;
for (let i = 2; existsSync(path.join(backupDir, name)); i++) name = `${base}-${i}`;
const target = path.join(backupDir, name);
mkdirSync(target, { mode: 0o700 });

const { PrismaClient } = await import("@prisma/client");
const copyDb = path.join(target, "contadorsmart.db");
try {
  // 1. Base: copia consistente con la app en marcha.
  const live = new PrismaClient({ datasourceUrl: `file:${dbPath.split("\\").join("/")}` });
  try {
    await live.$executeRawUnsafe(`VACUUM INTO '${copyDb.replace(/'/g, "''")}'`);
  } finally {
    await live.$disconnect();
  }
  chmodSync(copyDb, 0o600);

  // 2. Verificación de la copia (se abre la copia, no la base en uso).
  const copy = new PrismaClient({ datasourceUrl: `file:${copyDb.split("\\").join("/")}` });
  let studies = 0;
  let users = 0;
  try {
    const check = await copy.$queryRawUnsafe("PRAGMA integrity_check");
    const result = Object.values(check[0] ?? {})[0];
    if (result !== "ok") throw new Error(`la copia de la base no pasó el control de integridad (${result}).`);
    studies = await copy.study.count();
    users = await copy.user.count();
    if (studies === 0) throw new Error("la copia de la base no tiene ningún estudio.");
  } finally {
    await copy.$disconnect();
  }

  // 3. Archivos subidos (si todavía no hay ninguno, la carpeta puede no existir).
  let files = 0;
  if (existsSync(storageDir)) {
    const tarFile = path.join(target, "archivos.tar.gz");
    // Nombre relativo (cwd = carpeta de la copia): algunos tar leen "C:" en Windows como un servidor remoto.
    execFileSync("tar", ["-czf", "archivos.tar.gz", "-C", storageDir, "."], { cwd: target, stdio: "inherit" });
    chmodSync(tarFile, 0o600);
    const listing = execFileSync("tar", ["-tzf", "archivos.tar.gz"], { cwd: target, encoding: "utf8" });
    files = listing.split("\n").filter((l) => l && !l.endsWith("/")).length;
  }

  const size = (f) => (existsSync(f) ? statSync(f).size : 0);
  const summary = [
    `Copia de ContadorIA del ${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute} (hora de Argentina).`,
    `Base: contadorsmart.db (${size(copyDb)} bytes) · ${studies} estudio(s), ${users} usuario(s) · integridad OK.`,
    existsSync(storageDir) ? `Archivos: archivos.tar.gz (${files} archivo(s)).` : "Archivos: todavía no había archivos subidos.",
    "Para restaurar: docs/copias-de-seguridad.md (scripts/restaurar-respaldo.mjs).",
  ];
  writeFileSync(path.join(target, "LEEME.txt"), `${summary.join("\n")}\n`, { mode: 0o600 });
  log(`OK ${target}: ${studies} estudio(s), ${users} usuario(s), ${files} archivo(s).`);
} catch (err) {
  // Una copia a medias no debe quedar como si fuera buena.
  rmSync(target, { recursive: true, force: true });
  fail(err instanceof Error ? err.message : String(err));
}

// 4. Rotación: se conservan las últimas `keep` copias completas.
const all = readdirSync(backupDir)
  .filter((d) => NAME.test(d) && existsSync(path.join(backupDir, d, "LEEME.txt")))
  .sort();
for (const old of all.slice(0, Math.max(0, all.length - keep))) {
  rmSync(path.join(backupDir, old), { recursive: true, force: true });
  log(`borrada la copia vieja ${old}.`);
}
