"use client";

import { useEffect, useState } from "react";
import { ActionForm, useActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { Feedback, FieldError } from "@/components/forms";
import { inputClass, labelClass } from "@/components/ui";
import {
  deleteFiscalKeyAction,
  revealFiscalKeyAction,
  saveFiscalKeyAction,
  type RevealState,
  type VaultState,
} from "@/modules/fiscal/vault-actions";

/** El cliente guarda o reemplaza su clave fiscal. El campo se vacía al guardar: la clave no se vuelve a mostrar. */
export function SaveFiscalKeyForm({ taxpayerId, saved }: { taxpayerId: string; saved: boolean }) {
  const [state, action] = useActionForm<VaultState>(saveFiscalKeyAction, {});
  const [show, setShow] = useState(false);
  const e = state.fieldErrors ?? {};
  const id = `fk-${taxpayerId}`;
  return (
    <ActionForm form={action} resetOnSuccess className="space-y-3" noValidate autoComplete="off">
      <Feedback state={state} />
      <input type="hidden" name="taxpayerId" value={taxpayerId} />
      <div className="max-w-sm">
        <label htmlFor={id} className={labelClass}>
          {saved ? "Clave fiscal nueva" : "Clave fiscal de ARCA"}
        </label>
        <div className="flex gap-2">
          <input
            id={id}
            name="secret"
            type={show ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            aria-invalid={!!e.secret}
            aria-describedby={e.secret ? `${id}-error` : undefined}
            className={inputClass}
          />
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            className="shrink-0 rounded-lg border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50"
            aria-pressed={show}
          >
            {show ? "Ocultar" : "Mostrar"}
          </button>
        </div>
        <FieldError id={`${id}-error`} message={e.secret} />
      </div>
      <div>
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" name="consent" className="mt-1" aria-invalid={!!e.consent} aria-describedby={e.consent ? `${id}-consent-error` : undefined} />
          <span>Acepto que el estudio contable pueda verla para hacer trámites en ARCA por mí. Sé que cada vez que la vea me llega un correo.</span>
        </label>
        <FieldError id={`${id}-consent-error`} message={e.consent} />
      </div>
      <SubmitButton pendingText="Guardando…">{saved ? "Reemplazar clave" : "Guardar clave cifrada"}</SubmitButton>
    </ActionForm>
  );
}

/** Borra la clave guardada (cliente o estudio). */
export function DeleteFiscalKeyForm({ taxpayerId, label = "Borrar la clave guardada" }: { taxpayerId: string; label?: string }) {
  const [state, action] = useActionForm<VaultState>(deleteFiscalKeyAction, {});
  return (
    <ActionForm form={action} className="space-y-2" confirmMessage="¿Borrar la clave fiscal guardada? No se puede deshacer.">
      <Feedback state={state} />
      <input type="hidden" name="taxpayerId" value={taxpayerId} />
      <button
        type="submit"
        disabled={action.pending}
        className="rounded-lg border border-red-300 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-70"
      >
        {action.pending ? "Borrando…" : label}
      </button>
    </ActionForm>
  );
}

const SHOW_SECONDS = 60;

/** El estudio ve la clave: pide su contraseña y la muestra 60 segundos. */
export function RevealFiscalKeyForm({ taxpayerId }: { taxpayerId: string }) {
  const [state, action] = useActionForm<RevealState>(revealFiscalKeyAction, {});
  const [left, setLeft] = useState(0);
  const [copied, setCopied] = useState(false);
  const e = state.fieldErrors ?? {};
  const id = `fk-pw-${taxpayerId}`;

  useEffect(() => {
    if (!state.secret) return;
    setLeft(SHOW_SECONDS);
    setCopied(false);
    const timer = setInterval(() => setLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(timer);
  }, [state.at, state.secret]);

  const visible = !!state.secret && left > 0;
  return (
    <div className="space-y-3">
      {visible ? (
        <div role="status" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm text-amber-900">{state.message}</p>
          <p className="break-all font-mono text-lg text-slate-900" data-testid="clave-fiscal-visible">
            {state.secret}
          </p>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <button
              type="button"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-slate-700 hover:bg-slate-50"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(state.secret ?? "");
                  setCopied(true);
                } catch {
                  setCopied(false);
                }
              }}
            >
              {copied ? "Copiada" : "Copiar"}
            </button>
            <button type="button" className="text-slate-600 underline" onClick={() => setLeft(0)}>
              Ocultar ahora
            </button>
            <span className="text-slate-600">Se oculta en {left} s.</span>
          </div>
        </div>
      ) : (
        <ActionForm form={action} resetOnSuccess className="space-y-3" noValidate>
          {!state.ok && <Feedback state={state} />}
          <input type="hidden" name="taxpayerId" value={taxpayerId} />
          <div className="max-w-sm">
            <label htmlFor={id} className={labelClass}>
              Tu contraseña de ContadorIA
            </label>
            <input
              id={id}
              name="password"
              type="password"
              autoComplete="current-password"
              aria-invalid={!!e.password}
              aria-describedby={e.password ? `${id}-error` : `${id}-hint`}
              className={inputClass}
            />
            {e.password ? (
              <FieldError id={`${id}-error`} message={e.password} />
            ) : (
              <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">
                Queda registrado quién la vio y cuándo, y se le avisa al cliente por correo.
              </p>
            )}
          </div>
          <SubmitButton pendingText="Abriendo…">Ver clave fiscal</SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}
