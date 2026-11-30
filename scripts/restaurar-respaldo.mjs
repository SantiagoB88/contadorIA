// Restaurar una copia hecha con scripts/backup.mjs. Uso (en el VPS, con la app DETENIDA):
//   node scripts/restaurar-respaldo.mjs 2026-11-30-0330             → solo revisa la copia y dice qué haría
//   node scripts/restaurar-respaldo.mjs 2026-11-30-0330 --confirmar → restaura
// Nunca borra los datos actuales: los mueve a DATA_DIR/antes-de-restaurar-<fecha>/ para poder volver atrás.
// Variables: las mismas que scripts/backup.mjs (DATA_DIR, DATABASE_URL, STORAGE_DIR, BACKUP_DIR).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

const dataDir = process.env.DATA_DIR || "/var/lib/contadorsmart";
const dbUrl = process.env.DATABASE_URL || `file:${path.join(dataDir, "contadorsmart.db").split("\\").join("/")}`;
const storageDir = process.env.STORAGE_DIR || path.join(dataDir, "storage");
const backupDir = path.resolve(process.env.BACKUP_DIR || "/var/backups/contadorsmart");

const fail = (msg) => {
  console.error(`[restaurar] ERROR: ${msg}`);
  process.exit(1);
};
const args = process.argv.slice(2);
const confirm = args.includes("--confirmar");
const which = args.find((a) => !a.startsWith("--"));
if (!which) fail("indicá qué copia restaurar, por ejemplo: node scripts/restaurar-respaldo.mjs 2026-11-30-0330");
const source = path.isAbsolute(which) ? which : path.join(backupDir, which);
const sourceDb = path.join(source, "contadorsmart.db");
const sourceTar = path.join(source, "archivos.tar.gz");
if (!existsSync(sourceDb)) fail(`no encuentro ${sourceDb}.`);
if (!dbUrl.startsWith("file:")) fail("DATABASE_URL no es una base SQLite (file:...).");
const dbPath = path.resolve(dbUrl.slice("file:".length));

// La app no puede estar funcionando mientras se reemplaza su base.
if (process.platform === "linux") {
  let state = "";
  try {
    state = execFileSync("systemctl", ["is-active", "contadorsmart"], { encoding: "utf8" }).trim();
  } catch (err) {
    state = String(err.stdout ?? "").trim();
  }
  if (state === "active" || state === "activating") fail("la app está funcionando. Primero: systemctl stop contadorsmart");
}

// 1. Revisar la copia antes de tocar nada.
const { PrismaClient } = await import("@prisma/client");
const copy = new PrismaClient({ datasourceUrl: `file:${sourceDb.split("\\").join("/")}` });
let studies = 0;
let users = 0;
try {
  const check = await copy.$queryRawUnsafe("PRAGMA integrity_check");
  const result = Object.values(check[0] ?? {})[0];
  if (result !== "ok") throw new Error(String(result));
  studies = await copy.study.count();
  users = await copy.user.count();
} catch (err) {
  fail(`la copia está dañada o no es una base de ContadorIA (${err?.meta?.message ?? err?.message ?? err}). Probá con otra.`);
} finally {
  await copy.$disconnect();
}
const hasFiles = existsSync(sourceTar);
try {
  if (hasFiles) execFileSync("tar", ["-tzf", "archivos.tar.gz"], { cwd: source, stdio: "ignore" });
} catch {
  fail("el archivo archivos.tar.gz de la copia está dañado. Probá con otra.");
}
console.log(`[restaurar] Copia ${source}: integridad OK, ${studies} estudio(s), ${users} usuario(s)${hasFiles ? ", con archivos" : ", sin archivos"}.`);

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
const aside = path.join(dataDir, `antes-de-restaurar-${stamp}`);
if (!confirm) {
  console.log(`[restaurar] No se cambió nada. Con --confirmar:`);
  console.log(`  - la base actual y la carpeta de archivos se mueven a ${aside}`);
  console.log(`  - se copia la base de la copia en ${dbPath}${hasFiles ? ` y los archivos en ${storageDir}` : ""}`);
  process.exit(0);
}

// 2. Preparar todo al lado (misma carpeta de datos) sin tocar lo actual: si algo falla acá, no cambió nada.
const staging = path.join(dataDir, `restaurando-${stamp}`);
const stagingStorage = path.join(staging, "storage");
try {
  mkdirSync(stagingStorage, { recursive: true, mode: 0o700 });
  copyFileSync(sourceDb, path.join(staging, "contadorsmart.db"));
  if (hasFiles) {
    // Se extrae parado en la carpeta destino con una ruta relativa al .tar.gz (algunos tar de Windows no aceptan "C:").
    const rel = path.relative(stagingStorage, sourceTar).split(path.sep).join("/");
    execFileSync("tar", ["-xzf", path.isAbsolute(rel) ? sourceTar : rel], { cwd: stagingStorage, stdio: "inherit" });
  }
} catch (err) {
  rmSync(staging, { recursive: true, force: true });
  fail(`no se pudo preparar la copia; no se cambió nada (${err instanceof Error ? err.message : err}).`);
}

// 3. Cambio: lo actual se aparta (sin borrar) y entra lo preparado. Son renombres dentro de la misma carpeta.
mkdirSync(aside, { recursive: true, mode: 0o700 });
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  if (existsSync(dbPath + suffix)) renameSync(dbPath + suffix, path.join(aside, path.basename(dbPath) + suffix));
}
if (existsSync(storageDir)) renameSync(storageDir, path.join(aside, path.basename(storageDir)));
renameSync(path.join(staging, "contadorsmart.db"), dbPath);
renameSync(stagingStorage, storageDir);
rmSync(staging, { recursive: true, force: true });

console.log(`[restaurar] Listo. Lo que había quedó en ${aside}.`);
if (process.platform === "linux" && process.getuid?.() === 0) {
  console.log("[restaurar] Como lo corriste como root, devolvé los permisos antes de arrancar:");
  console.log(`  chown -R contadorsmart:contadorsmart ${dataDir}`);
}
console.log("[restaurar] Después: systemctl start contadorsmart");
