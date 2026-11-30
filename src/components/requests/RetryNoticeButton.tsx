"use client";

import { ActionForm, useActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { Feedback } from "@/components/forms";
import { retryNoticeAction } from "@/modules/requests/actions";
import type { FormState } from "@/modules/admin/actions";

/** Reintentar un envío por WhatsApp que falló (no crea otra solicitud). */
export function RetryNoticeButton({ outboundId, requestId }: { outboundId: string; requestId: string }) {
  const [state, action] = useActionForm<FormState>(retryNoticeAction, {});
  return (
    <ActionForm form={action} className="mt-1 space-y-1">
      <input type="hidden" name="outboundId" value={outboundId} />
      <input type="hidden" name="requestId" value={requestId} />
      <SubmitButton pendingText="Reenviando…" className="px-3 py-1.5 text-xs">
        Reintentar envío
      </SubmitButton>
      {state.message && <Feedback state={state} />}
    </ActionForm>
  );
}
