import { whatsappTransport, type MessagingTransport } from "@/providers/messaging";
import { retryPendingInbound } from "./inbound";

// Reintento automático de mensajes de WhatsApp que fallaron (o quedaron a medias por un reinicio).
// Antes solo se reintentaban al llegar el siguiente mensaje de Meta; ahora, además, cada 2 minutos dentro del mismo
// proceso de la app (usa la misma cola por número, así que nunca procesa dos veces a la vez el mismo chat).
// Solo eventos de Meta de las últimas RETRY_MAX_HOURS: una respuesta de hace un día ya no le sirve a nadie.

export const RETRY_EVERY_MS = 2 * 60_000;
export const RETRY_MAX_HOURS = 6;

/** Una vuelta: reintenta los eventos de Meta pendientes recientes. Devuelve cuántos tomó. */
export async function retryTick(transport: MessagingTransport, origin: string, now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - RETRY_MAX_HOURS * 3_600_000);
  return retryPendingInbound({ transport, origin }, 20, "META", since);
}

/** Arranca el ciclo una sola vez por proceso. Sin WhatsApp configurado o sin APP_URL no hace nada. */
export function startInboundRetryLoop() {
  const g = globalThis as unknown as { botRetryLoop?: ReturnType<typeof setInterval> };
  if (g.botRetryLoop) return;
  const origin = process.env.APP_URL?.replace(/\/$/, "");
  if (!process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID || !origin) return;
  let running = false;
  g.botRetryLoop = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const n = await retryTick(whatsappTransport(), origin);
      if (n > 0) console.log(`[whatsapp] Reintento automático: ${n} mensaje(s) pendiente(s).`);
    } catch (err) {
      console.error("[whatsapp] Reintento automático fallido:", err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  }, RETRY_EVERY_MS);
  g.botRetryLoop.unref?.();
  console.log("[whatsapp] Reintento automático activo (cada 2 minutos).");
}
