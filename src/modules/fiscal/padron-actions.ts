"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { demoAction } from "@/lib/demo-journal";
import { padronStatusLabel, refreshTaxpayerPadron } from "./padron";

export type PadronRefreshState = { ok?: boolean; message?: string };

async function refreshPadronActionAccion(_prev: PadronRefreshState, formData: FormData): Promise<PadronRefreshState> {
  const user = await requireUser();
  // El contribuyente se valida contra la sesión (getAuthorizedTaxpayer dentro del servicio).
  const result = await refreshTaxpayerPadron(user, String(formData.get("taxpayerId") ?? ""), "WEB");
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath("/dashboard");
  revalidatePath("/admin");
  const status = result.view.last?.status;
  return { ok: status !== "PENDIENTE", message: `Consulta hecha: ${padronStatusLabel(status)}.` };
}

export const refreshPadronAction = demoAction(refreshPadronActionAccion);
