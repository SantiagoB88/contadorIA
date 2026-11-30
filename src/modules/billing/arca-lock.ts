import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

// Bloqueo corto en la base para pedir CAE de a uno por emisor, punto de venta y tipo (ARCA numera en forma
// correlativa: dos pedidos a la vez tomarían el mismo número). Si un proceso se corta, el bloqueo vence solo.
const TTL_MS = 60_000;
const WAIT_MS = 45_000;

export class LockBusyError extends Error {}

export async function withArcaLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const holder = randomUUID();
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      await prisma.arcaLock.create({ data: { key, holder, expiresAt: new Date(Date.now() + TTL_MS) } });
      break;
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      await prisma.arcaLock.deleteMany({ where: { key, expiresAt: { lt: new Date() } } }); // uno vencido se libera
      if (Date.now() > deadline) throw new LockBusyError("Hay otra emisión en curso para este punto de venta. Probá en unos segundos.");
      await new Promise((r) => setTimeout(r, 100 + Math.random() * 150));
    }
  }
  try {
    return await fn();
  } finally {
    await prisma.arcaLock.deleteMany({ where: { key, holder } });
  }
}
