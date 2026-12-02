"use client";

import { ActionForm, useActionForm } from "@/components/ActionForm";
import { creditNoteAction, deleteDraftAction, duplicateAction, emitInvoiceAction, type SimpleState, verifyInvoiceAction } from "@/modules/billing/actions";
import { SubmitButton } from "@/components/SubmitButton";
import { Feedback } from "@/components/forms";

/**
 * Confirmación de la emisión. La clave de idempotencia viene del servidor al dibujar la página:
 * un doble clic o un reintento mandan la misma clave y no se duplica el comprobante.
 */
const EMIT_LABEL = { PRODUCCION: "Emitir con ARCA (factura real)", HOMOLOGACION: "Emitir prueba con ARCA", SIMULADO: "Confirmar emisión simulada" } as const;

export function EmitPanel({
  invoiceId,
  idempotencyKey,
  isDemo,
  mode = "SIMULADO",
}: {
  invoiceId: string;
  idempotencyKey: string;
  isDemo: boolean;
  mode?: keyof typeof EMIT_LABEL;
}) {
  const [state, action] = useActionForm<SimpleState>(emitInvoiceAction, {});
  return (
    <ActionForm
      form={action}
      className="space-y-4"
      confirmMessage={mode === "PRODUCCION" ? "¿Emitir la factura con ARCA? Es una factura real con validez fiscal y no se puede borrar." : undefined}
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <Feedback state={state} />
      {isDemo && mode === "SIMULADO" && (
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" name="simulateRejection" className="mt-0.5 h-4 w-4 accent-brand-600" />
          <span>Simular un rechazo (para probar ese caso; no suma en los totales)</span>
        </label>
      )}
      <SubmitButton pendingText="Emitiendo…" className="w-full sm:w-auto">
        {EMIT_LABEL[mode]}
      </SubmitButton>
    </ActionForm>
  );
}

export function DeleteDraftButton({ invoiceId }: { invoiceId: string }) {
  const [state, action] = useActionForm<SimpleState>(deleteDraftAction, {});
  return (
    <ActionForm form={action} confirmMessage="¿Eliminar este borrador? No se puede deshacer.">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      {state.message && <p className="mb-2 text-sm text-red-700">{state.message}</p>}
      <button type="submit" className="rounded-lg border border-red-300 px-4 py-2.5 text-sm font-medium text-red-700 hover:bg-red-50">
        Eliminar borrador
      </button>
    </ActionForm>
  );
}

export function DuplicateButton({ invoiceId }: { invoiceId: string }) {
  const [state, action] = useActionForm<SimpleState>(duplicateAction, {});
  return (
    <ActionForm form={action}>
      <input type="hidden" name="invoiceId" value={invoiceId} />
      {state.message && <p className="mb-2 text-sm text-red-700">{state.message}</p>}
      <button
        type="submit"
        className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
      >
        Crear borrador a partir de esta
      </button>
    </ActionForm>
  );
}

/** Consulta en ARCA una factura que quedó pendiente (se perdió la respuesta). No vuelve a emitir. */
export function VerifyArcaButton({ invoiceId }: { invoiceId: string }) {
  const [state, action] = useActionForm<SimpleState>(verifyInvoiceAction, {});
  return (
    <ActionForm form={action} className="space-y-2">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <SubmitButton pendingText="Consultando ARCA…">Verificar con ARCA</SubmitButton>
      <Feedback state={state} />
    </ActionForm>
  );
}

/**
 * Anular una factura emitida con una nota de crédito C por el total. Pide motivo y una confirmación explícita.
 * withArca = la factura tiene CAE: la nota de crédito también se pide a ARCA.
 */
export function CreditNotePanel({ invoiceId, idempotencyKey, withArca }: { invoiceId: string; idempotencyKey: string; withArca: boolean }) {
  const [state, action] = useActionForm<SimpleState>(creditNoteAction, {});
  return (
    <details className="rounded-lg border border-slate-200 bg-white p-4">
      <summary className="cursor-pointer text-sm font-medium text-red-700">Anular con nota de crédito</summary>
      <ActionForm form={action} className="mt-3 space-y-3">
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <p className="text-sm text-slate-700">
          Se emite una <strong>nota de crédito C por el total</strong>, con la fecha de hoy y el mismo receptor. La factura
          queda anulada y deja de sumar en tus ingresos.
          {withArca
            ? " Como la factura tiene CAE, la nota de crédito también se pide a ARCA."
            : " Como la factura fue simulada, la nota de crédito también es simulada."}
        </p>
        <div>
          <label htmlFor={`nc-reason-${invoiceId}`} className="block text-sm font-medium text-slate-700">
            Motivo
          </label>
          <textarea
            id={`nc-reason-${invoiceId}`}
            name="reason"
            rows={2}
            minLength={5}
            maxLength={300}
            required
            placeholder="Por ejemplo: importe equivocado, se facturó dos veces"
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" name="confirm" required className="mt-0.5 h-4 w-4 accent-brand-600" />
          <span>Entiendo que la anulación no se puede deshacer.</span>
        </label>
        <Feedback state={state} />
        <SubmitButton pendingText="Emitiendo la nota de crédito…" className="w-full sm:w-auto">
          Emitir nota de crédito
        </SubmitButton>
      </ActionForm>
    </details>
  );
}
