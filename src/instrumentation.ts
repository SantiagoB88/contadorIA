// Next.js llama a register() una vez al arrancar el servidor. Acá se inician las tareas periódicas del piloto.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.VERCEL) return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { startInboundRetryLoop } = await import("@/modules/bot/retry-loop");
  startInboundRetryLoop();
}
