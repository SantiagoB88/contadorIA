"use client";

import { ActionForm, useActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { Feedback } from "@/components/forms";
import { refreshPadronAction, type PadronRefreshState } from "@/modules/fiscal/padron-actions";

/** Reintentar o actualizar la verificación en ARCA. La fila nueva la ven igual la web y el bot. */
export function PadronRefreshButton({ taxpayerId, label }: { taxpayerId: string; label: string }) {
  const [state, action] = useActionForm<PadronRefreshState>(refreshPadronAction, {});
  return (
    <ActionForm form={action} className="space-y-2">
      <input type="hidden" name="taxpayerId" value={taxpayerId} />
      <SubmitButton pendingText="Consultando ARCA…">{label}</SubmitButton>
      {state.message && <Feedback state={state} />}
    </ActionForm>
  );
}
