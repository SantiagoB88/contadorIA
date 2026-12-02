"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin, requireUser } from "@/lib/auth";
import { deleteFiscalKey, revealFiscalKey, saveFiscalKey } from "./vault";

// Sin demoAction: la clave fiscal no viaja en la copia de la demo que lleva el navegador (y en Vercel la función está
// apagada porque no hay FISCAL_VAULT_KEY).

export type VaultState = { ok?: boolean; message?: string; fieldErrors?: Record<string, string> };
export type RevealState = VaultState & { secret?: string; at?: number };

export async function saveFiscalKeyAction(_prev: VaultState, formData: FormData): Promise<VaultState> {
  const user = await requireUser();
  const result = await saveFiscalKey(
    user,
    String(formData.get("taxpayerId") ?? ""),
    String(formData.get("secret") ?? ""),
    formData.get("consent") === "on",
  );
  if (result.ok) revalidatePath("/perfil");
  return result;
}

export async function deleteFiscalKeyAction(_prev: VaultState, formData: FormData): Promise<VaultState> {
  const user = await requireUser();
  const taxpayerId = String(formData.get("taxpayerId") ?? "");
  const result = await deleteFiscalKey(user, taxpayerId);
  if (result.ok) {
    revalidatePath("/perfil");
    revalidatePath(`/admin/contribuyentes/${taxpayerId}`);
  }
  return result;
}

// Sin revalidatePath: si se vuelve a dibujar la ficha, la clave mostrada desaparecería al instante.
export async function revealFiscalKeyAction(_prev: RevealState, formData: FormData): Promise<RevealState> {
  const user = await requireAdmin();
  const result = await revealFiscalKey(user, String(formData.get("taxpayerId") ?? ""), String(formData.get("password") ?? ""));
  return result.ok ? { ok: true, message: result.message, secret: result.secret, at: Date.now() } : result;
}
